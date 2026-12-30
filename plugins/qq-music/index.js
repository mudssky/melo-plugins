// @ts-check
/// <reference path="../../types/melo-plugin.d.ts" />

const MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const QQ_QRC_KEY = '!@#)(*$%123ZXC!@!@#)(NHL'

function formatLrcTimestamp(ms) {
  const safe = Math.max(0, Math.floor(ms))
  const minutes = Math.floor(safe / 60000)
  const seconds = Math.floor((safe % 60000) / 1000)
  const centis = Math.floor((safe % 1000) / 10)
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`
}

function decodeXmlEntities(str) {
  if (!str) return ''
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(/&amp;/g, '&')
}

function extractLyricXmlContent(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const m = /LyricContent="([^"]*)"/i.exec(trimmed)
  if (m) {
    return decodeXmlEntities(m[1]).trim()
  }
  return trimmed
}

function decryptQrcHex(hex) {
  if (!hex || typeof hex !== 'string') return ''
  const clean = hex.trim()
  if (!clean) return ''
  // 若本身已是明文（非纯偶数位十六进制），直接返回
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return extractLyricXmlContent(clean)
  }
  const b64 = melo.crypto.des3Decrypt({
    data: clean,
    key: QQ_QRC_KEY,
    mode: 'ecb',
    variant: 'qq_qrc',
    padding: 'none',
    dataEncoding: 'hex',
    keyEncoding: 'utf8',
    outputEncoding: 'base64',
  })
  const inflated = melo.codec.zlibInflate(b64, {
    inputEncoding: 'base64',
    outputEncoding: 'utf8',
  })
  return extractLyricXmlContent(inflated)
}

function qrcToLrc(qrc) {
  if (!qrc || typeof qrc !== 'string') return undefined
  const out = []
  for (const rawLine of qrc.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    // 已是标准 [mm:ss.xx] 行则直接保留
    if (/^\[\d{2}:\d{2}\.\d{2,3}\]/.test(line)) {
      out.push(line)
      continue
    }
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line)
    if (!m) continue
    const startMs = Number(m[1])
    const body = m[3].replace(/\(\d+,\d+\)/g, '').trim()
    if (body) {
      out.push(`${formatLrcTimestamp(startMs)}${body}`)
    }
  }
  return out.length > 0 ? out.join('\n') : undefined
}

async function musicuCall(moduleName, methodName, param) {
  const userCookie = melo.config.get('cookie')
  const headers = {
    'Content-Type': 'application/json',
    Referer: 'https://y.qq.com/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  }
  if (typeof userCookie === 'string' && userCookie.trim()) {
    headers.Cookie = userCookie.trim()
  }

  const body = JSON.stringify({
    comm: {
      ct: 20,
      cv: 1859,
      uin: '0',
      format: 'json',
      platform: 'yqq',
    },
    req_1: {
      module: moduleName,
      method: methodName,
      param,
    },
  })

  const resp = await melo.http.fetch({
    url: MUSICU_URL,
    method: 'POST',
    headers,
    body,
    timeout_ms: 10000,
  })
  if (!resp.ok) {
    throw new Error(`QQ Music API HTTP ${resp.status}`)
  }
  const json = JSON.parse(resp.body)
  const req1 = json && json.req_1 ? json.req_1 : null
  if (!req1 || req1.code !== 0) {
    const reqCode = req1 ? req1.code : 'missing'
    throw new Error(
      `QQ Music API error top=${json && json.code} req_1=${reqCode}`,
    )
  }
  return req1.data || {}
}

function parseReleaseDate(str) {
  if (!str || typeof str !== 'string') return {}
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str.trim())
  if (!m) return {}
  const year = Number(m[1])
  return {
    release_date: `${m[1]}-${m[2]}-${m[3]}`,
    year: Number.isFinite(year) && year > 1900 ? year : undefined,
  }
}

async function searchSongs(keyword, limit) {
  const data = await musicuCall(
    'music.search.SearchCgiService',
    'DoSearchForQQMusicDesktop',
    {
      num_per_page: Number(limit || 10),
      page_num: 1,
      query: keyword,
      search_type: 0,
      grp: 1,
    },
  )
  const list =
    data && data.body && data.body.song && Array.isArray(data.body.song.list)
      ? data.body.song.list
      : []
  return list
}

/** @type {import('../../types/melo-plugin').MeloPlugin} */
globalThis.meloPlugin = {
  async scrapeMetadata(req) {
    const keyword = [req.title, req.artist]
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
      .trim()
    if (!keyword) {
      return { candidates: [] }
    }

    const songs = await searchSongs(keyword, 10)
    const candidates = songs.map((song) => {
      const artists = Array.isArray(song.singer)
        ? song.singer
            .map((s) => (s && s.name ? s.name.trim() : ''))
            .filter(Boolean)
            .join(' / ')
        : undefined
      const album = song.album || {}
      const albumMid = album.mid || album.pmid
      const cover_url = albumMid
        ? `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg`
        : undefined
      const { year, release_date } = parseReleaseDate(
        song.time_public || album.time_public,
      )
      return {
        external_id: song.id != null ? String(song.id) : undefined,
        title: song.title || song.name || undefined,
        artist: artists || undefined,
        album: album.title || album.name || undefined,
        year,
        release_date,
        track_number:
          typeof song.index_album === 'number' && song.index_album > 0
            ? song.index_album
            : undefined,
        disc_number:
          typeof song.index_cd === 'number' && song.index_cd > 0
            ? song.index_cd
            : undefined,
        duration_seconds:
          typeof song.interval === 'number' && song.interval > 0
            ? song.interval
            : undefined,
        cover_url,
        cover_width: cover_url ? 800 : undefined,
        cover_height: cover_url ? 800 : undefined,
      }
    })

    return { candidates }
  },

  async searchLyrics(req) {
    let songId =
      typeof req.external_id === 'string' && /^\d+$/.test(req.external_id.trim())
        ? Number(req.external_id.trim())
        : null
    let matchedTitle = req.title
    let matchedArtist = req.artist

    if (!songId) {
      const keyword = [req.title, req.artist].filter(Boolean).join(' ').trim()
      if (!keyword) return { candidates: [] }
      const songs = await searchSongs(keyword, 3)
      if (songs.length === 0 || !songs[0].id) {
        return { candidates: [] }
      }
      songId = Number(songs[0].id)
      matchedTitle = songs[0].title || songs[0].name || matchedTitle
      if (Array.isArray(songs[0].singer) && songs[0].singer.length > 0) {
        matchedArtist = songs[0].singer.map((s) => s.name).join(' / ')
      }
    }

    const data = await musicuCall(
      'music.musichallSong.PlayLyricInfo',
      'GetPlayLyricInfo',
      {
        songID: songId,
        crypt: 1,
        qrc: 1,
        qrc_t: 0,
        roma: 1,
        roma_t: 0,
        trans: 1,
        trans_t: 0,
        type: 0,
        lrc_t: 0,
      },
    )

    let decryptedLyric = ''
    if (data && typeof data.lyric === 'string' && data.lyric.trim()) {
      try {
        decryptedLyric = decryptQrcHex(data.lyric)
      } catch (err) {
        melo.log('warn', `qq-music decrypt lyric failed: ${err.message}`)
      }
    }

    let decryptedTrans = ''
    if (data && typeof data.trans === 'string' && data.trans.trim()) {
      try {
        decryptedTrans = decryptQrcHex(data.trans)
      } catch {
        // 译文解密失败时忽略
      }
    }

    let decryptedRoma = ''
    if (data && typeof data.roma === 'string' && data.roma.trim()) {
      try {
        decryptedRoma = decryptQrcHex(data.roma)
      } catch {
        // 罗马音解密失败时忽略
      }
    }

    if (!decryptedLyric) {
      return { candidates: [] }
    }

    const isVerbatimQrc = /\[\d+,\d+\]/.test(decryptedLyric)
    const preferVerbatim = req.prefer_verbatim !== false
    const synced = isVerbatimQrc ? qrcToLrc(decryptedLyric) : decryptedLyric

    return {
      candidates: [
        {
          id: String(songId),
          title: matchedTitle,
          artist: matchedArtist,
          format: isVerbatimQrc && preferVerbatim ? 'qrc' : 'lrc',
          verbatim_lyrics:
            isVerbatimQrc && preferVerbatim ? decryptedLyric : undefined,
          synced_lyrics: synced || undefined,
          translated_lyrics: decryptedTrans || undefined,
          romanized_lyrics: decryptedRoma || undefined,
        },
      ],
    }
  },
}
