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

  async getTopLists() {
    const data = await musicuCall('musicToplist.ToplistInfoServer', 'GetAll', {})
    const rawGroups = Array.isArray(data && data.group) ? data.group : []
    const groups = rawGroups
      .map((g) => ({
        title: String((g && g.groupName) || '排行榜'),
        items: (Array.isArray(g && g.toplist) ? g.toplist : [])
          .filter((item) => item && item.topId != null)
          .map((item) => ({
            id: String(item.topId),
            title: String(item.title || item.musichallTitle || ''),
            description:
              typeof item.intro === 'string' && item.intro.trim()
                ? item.intro.trim()
                : undefined,
            cover_url: normalizeQqPic(item.frontPicUrl || item.headPicUrl),
            update_frequency:
              typeof item.updateTips === 'string' && item.updateTips.trim()
                ? item.updateTips.trim()
                : undefined,
            play_count:
              typeof item.listenNum === 'number' && item.listenNum > 0
                ? Math.floor(item.listenNum)
                : undefined,
          })),
      }))
      .filter((g) => g.items.length > 0)
    return { groups }
  },

  async getTopListDetail(req) {
    const page = Math.max(1, Number(req && req.page) || 1)
    const limit = Math.min(100, Math.max(1, Number(req && req.limit) || 50))
    const offset = (page - 1) * limit
    const data = await musicuCall(
      'musicToplist.ToplistInfoServer',
      'GetDetail',
      {
        topId: Number(req.id),
        offset,
        num: limit,
      },
    )
    const meta = (data && data.data) || {}
    const list = Array.isArray(data && data.songInfoList)
      ? data.songInfoList
      : []
    const tracks = list.map(mapQqSongToTrack).filter(Boolean)
    const totalNum = Number(meta.totalNum || 0)
    return {
      id: String(req.id),
      title: String(meta.title || meta.titleDetail || ''),
      description:
        typeof meta.intro === 'string' && meta.intro.trim()
          ? meta.intro.trim()
          : undefined,
      cover_url: normalizeQqPic(meta.frontPicUrl || meta.headPicUrl),
      play_count:
        typeof meta.listenNum === 'number' && meta.listenNum > 0
          ? Math.floor(meta.listenNum)
          : undefined,
      tracks,
      has_more: totalNum > 0 ? offset + tracks.length < totalNum : false,
    }
  },

  async getRecommendSheetTags() {
    const data = await musicuCall(
      'music.playlist.PlaylistSquare',
      'GetAllTag',
      {},
    )
    const rawGroups = Array.isArray(data && data.v_group) ? data.v_group : []
    const groups = rawGroups
      .map((g) => ({
        title: String((g && g.group_name) || '分类'),
        tags: (Array.isArray(g && g.v_item) ? g.v_item : [])
          .filter((t) => t && t.id != null && t.name)
          .map((t) => ({ id: String(t.id), name: String(t.name) })),
      }))
      .filter((g) => g.tags.length > 0)
    const pinned = groups
      .flatMap((g) => g.tags.slice(0, 2))
      .slice(0, 8)
    return { pinned, groups }
  },

  async getRecommendSheets(req) {
    const page = Math.max(1, Number(req && req.page) || 1)
    const limit = Math.min(50, Math.max(1, Number(req && req.limit) || 24))
    const tagId = Number(req && req.tag)
    if (Number.isFinite(tagId) && tagId > 0) {
      const data = await musicuCall(
        'music.playlist.PlayListCategory',
        'get_playlist_by_category',
        {
          id: tagId,
          curPage: page,
          size: limit,
          order: 5,
          titleid: tagId,
        },
      )
      const raw = Array.isArray(data && data.v_playlist)
        ? data.v_playlist
        : []
      const sheets = raw.map(mapQqSheet).filter(Boolean)
      const total = Number((data && data.total) || 0)
      return {
        sheets,
        has_more: total > 0 ? page * limit < total : sheets.length >= limit,
      }
    }
    const data = await musicuCall(
      'music.playlist.PlaylistSquare',
      'GetRecommendFeed',
      {
        From: (page - 1) * limit,
        Size: limit,
      },
    )
    const raw = Array.isArray(data && data.List) ? data.List : []
    const sheets = raw
      .map((entry) => {
        const basic = (entry && entry.Playlist && entry.Playlist.basic) || {}
        if (!basic.tid) return null
        return {
          id: String(basic.tid),
          title: String(basic.title || ''),
          description:
            typeof basic.desc === 'string' && basic.desc.trim()
              ? basic.desc.trim()
              : undefined,
          artist:
            basic.creator && typeof basic.creator.nick === 'string'
              ? basic.creator.nick
              : undefined,
          cover_url: normalizeQqPic(
            basic.cover && (basic.cover.medium_url || basic.cover.default_url),
          ),
          play_count:
            typeof basic.play_cnt === 'number' && basic.play_cnt > 0
              ? Math.floor(basic.play_cnt)
              : undefined,
        }
      })
      .filter(Boolean)
    return {
      sheets,
      has_more: Boolean(data && data.HasMore) || sheets.length >= limit,
    }
  },

  async getSheetDetail(req) {
    const page = Math.max(1, Number(req && req.page) || 1)
    const limit = Math.min(100, Math.max(1, Number(req && req.limit) || 50))
    const offset = (page - 1) * limit
    const data = await musicuCall(
      'music.srfDissInfo.aiDissInfo',
      'uniform_get_Dissinfo',
      {
        disstid: Number(req.id),
        onlysonglist: 0,
        song_begin: offset,
        song_num: limit,
        tag: 1,
        userinfo: 1,
      },
    )
    const dir = (data && data.dirinfo) || {}
    const list = Array.isArray(data && data.songlist) ? data.songlist : []
    const tracks = list.map(mapQqSongToTrack).filter(Boolean)
    const total = Number(dir.songnum || data.total_song_num || 0)
    return {
      id: String(dir.id != null ? dir.id : req.id),
      title: String(dir.title || ''),
      description:
        typeof dir.desc === 'string' && dir.desc.trim()
          ? dir.desc.trim()
          : undefined,
      artist:
        dir.creator && typeof dir.creator.nick === 'string'
          ? dir.creator.nick
          : undefined,
      cover_url: normalizeQqPic(dir.picurl || dir.picurl2),
      play_count:
        typeof dir.listennum === 'number' && dir.listennum > 0
          ? Math.floor(dir.listennum)
          : undefined,
      tracks,
      has_more: total > 0 ? offset + tracks.length < total : false,
    }
  },
}

function normalizeQqPic(raw) {
  if (!raw || typeof raw !== 'string') return undefined
  return raw.trim().replace(/^http:\/\//i, 'https://') || undefined
}

function mapQqSongToTrack(song) {
  if (!song || song.id == null) return null
  const album = song.album || {}
  const albumMid =
    typeof album.mid === 'string' && album.mid.trim() ? album.mid.trim() : null
  return {
    id: String(song.id),
    title: String(song.title || song.name || ''),
    artist: Array.isArray(song.singer)
      ? song.singer
          .map((s) => (s && s.name ? s.name.trim() : ''))
          .filter(Boolean)
          .join(' / ')
      : undefined,
    album: album.title || album.name || undefined,
    duration_seconds:
      typeof song.interval === 'number' && song.interval > 0
        ? song.interval
        : undefined,
    cover_url: albumMid
      ? `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg`
      : undefined,
  }
}

function mapQqSheet(p) {
  if (!p || p.tid == null) return null
  return {
    id: String(p.tid),
    title: String(p.title || ''),
    description:
      typeof p.desc === 'string' && p.desc.trim() ? p.desc.trim() : undefined,
    artist:
      p.creator_info && typeof p.creator_info.nick === 'string'
        ? p.creator_info.nick
        : undefined,
    cover_url: normalizeQqPic(p.cover_url_medium || p.cover_url_small),
    play_count:
      typeof p.access_num === 'number' && p.access_num > 0
        ? Math.floor(p.access_num)
        : undefined,
    track_count:
      typeof p.song_ids === 'object' && Array.isArray(p.song_ids)
        ? p.song_ids.length
        : undefined,
  }
}
