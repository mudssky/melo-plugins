// @ts-check
/// <reference path="../../types/melo-plugin.d.ts" />

const EAPI_KEY = 'e82ckenh8dichen8'
const ID_XOR_KEY = '3go8&$8*3*3h0k(2)2'
const ANON_CACHE_KEY = 'netease:anon_session:v1'
const ANON_TTL_SECONDS = 8 * 24 * 3600

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.1.3.203419'

function formatLrcTimestamp(ms) {
  const safe = Math.max(0, Math.floor(ms))
  const minutes = Math.floor(safe / 60000)
  const seconds = Math.floor((safe % 60000) / 1000)
  const centis = Math.floor((safe % 1000) / 10)
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`
}

function yrcToLrc(yrc) {
  if (!yrc || typeof yrc !== 'string') return undefined
  const out = []
  for (const rawLine of yrc.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('{')) continue
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line)
    if (!m) continue
    const startMs = Number(m[1])
    const body = m[3].replace(/\(\d+,\d+,\d+\)/g, '').trim()
    if (body) {
      out.push(`${formatLrcTimestamp(startMs)}${body}`)
    }
  }
  return out.length > 0 ? out.join('\n') : undefined
}

function parseSetCookies(setCookies) {
  const jar = {}
  if (!Array.isArray(setCookies)) return jar
  for (const line of setCookies) {
    if (typeof line !== 'string') continue
    const firstPart = line.split(';')[0]
    const eqIdx = firstPart.indexOf('=')
    if (eqIdx <= 0) continue
    const k = firstPart.slice(0, eqIdx).trim()
    const v = firstPart.slice(eqIdx + 1).trim()
    if (k && v) jar[k] = v
  }
  return jar
}

function parseCookieString(raw) {
  const jar = {}
  if (!raw || typeof raw !== 'string') return jar
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=')
    if (eqIdx <= 0) continue
    const k = part.slice(0, eqIdx).trim()
    const v = part.slice(eqIdx + 1).trim()
    if (k && v) jar[k] = v
  }
  return jar
}

function buildAnonUsername(deviceId) {
  let xored = ''
  for (let i = 0; i < deviceId.length; i++) {
    const code =
      deviceId.charCodeAt(i) ^ ID_XOR_KEY.charCodeAt(i % ID_XOR_KEY.length)
    xored += String.fromCharCode(code)
  }
  const md5Hex = melo.crypto.md5(xored, 'utf8')
  const digestB64 = melo.codec.base64Encode(md5Hex, 'hex')
  return melo.codec.base64Encode(`${deviceId} ${digestB64}`, 'utf8')
}

function encodeEapiParams(apiPath, payloadObj) {
  const text = JSON.stringify(payloadObj)
  const digest = melo.crypto.md5(
    `nobody${apiPath}use${text}md5forencrypt`,
    'utf8',
  )
  const plain = `${apiPath}-36cd479b6b5-${text}-36cd479b6b5-${digest}`
  return melo.crypto
    .aesEncrypt({
      mode: 'ecb',
      data: plain,
      key: EAPI_KEY,
      padding: 'pkcs7',
      dataEncoding: 'utf8',
      keyEncoding: 'utf8',
      outputEncoding: 'hex',
    })
    .toUpperCase()
}

function decodeEapiBody(resp) {
  const bodyStr = (resp.body || '').trim()
  if (bodyStr.startsWith('{') || bodyStr.startsWith('[')) {
    return JSON.parse(bodyStr)
  }
  if (!resp.body_base64) {
    throw new Error(`empty EAPI response (status=${resp.status})`)
  }
  const decrypted = melo.crypto.aesDecrypt({
    mode: 'ecb',
    data: resp.body_base64,
    key: EAPI_KEY,
    padding: 'pkcs7',
    dataEncoding: 'base64',
    keyEncoding: 'utf8',
    outputEncoding: 'utf8',
  })
  return JSON.parse(decrypted)
}

function buildEapiHeaderJson(cookies, deviceId) {
  return JSON.stringify({
    os: 'pc',
    appver: '3.1.3.203419',
    deviceId: deviceId || '00000000000000000000000000000000',
    requestId: String(Math.floor(Date.now() % 100000000)),
    clientSign: '',
    osver: 'Microsoft-Windows-10-Professional-build-22631-64bit',
    NmId: cookies.NMTID || '',
    MUSIC_A: cookies.MUSIC_A || '',
    MUSIC_U: cookies.MUSIC_U || '',
    __csrf: cookies.__csrf || '',
  })
}

async function rawEapiRequest(apiPath, eapiEndpoint, payload, cookies, deviceId) {
  const fullPayload = Object.assign({}, payload, {
    header: buildEapiHeaderJson(cookies, deviceId),
    e_r: 'true',
  })
  const params = encodeEapiParams(apiPath, fullPayload)
  const cookieHeader = Object.entries(cookies)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')

  const headers = {
    Accept: '*/*',
    'Content-Type': 'application/x-www-form-urlencoded',
    Origin: 'orpheus://orpheus',
    Referer: 'orpheus://orpheus',
    'User-Agent': DESKTOP_UA,
  }
  if (cookieHeader) {
    headers.Cookie = cookieHeader
  }

  const resp = await melo.http.fetch({
    url: `https://interface.music.163.com${eapiEndpoint}`,
    method: 'POST',
    headers,
    body: `params=${encodeURIComponent(params)}`,
    timeout_ms: 10000,
    response_as_base64: true,
  })
  if (!resp.ok) {
    throw new Error(`netease EAPI HTTP ${resp.status}`)
  }
  const json = decodeEapiBody(resp)
  return { json, setCookies: parseSetCookies(resp.set_cookies) }
}

async function getSession() {
  const userCookie = melo.config.get('cookie')
  if (typeof userCookie === 'string' && userCookie.trim()) {
    return {
      cookies: parseCookieString(userCookie.trim()),
      deviceId: '00000000000000000000000000000000',
    }
  }

  const cached = await melo.cache.get(ANON_CACHE_KEY)
  if (cached) {
    try {
      const parsed = JSON.parse(cached)
      if (parsed && parsed.cookies && parsed.cookies.MUSIC_A) {
        return parsed
      }
    } catch {
      // 忽略损坏缓存，重新注册游客会话
    }
  }

  const deviceId = melo.crypto.randomHex(26).toUpperCase()
  const username = buildAnonUsername(deviceId)
  const { setCookies } = await rawEapiRequest(
    '/api/register/anonimous',
    '/eapi/register/anonimous',
    { username },
    {},
    deviceId,
  )

  const session = {
    deviceId,
    cookies: {
      os: 'pc',
      appver: '3.1.3.203419',
      NMTID: setCookies.NMTID || '',
      MUSIC_A: setCookies.MUSIC_A || '',
      __csrf: setCookies.__csrf || '',
    },
  }
  if (session.cookies.MUSIC_A) {
    await melo.cache.set(ANON_CACHE_KEY, JSON.stringify(session), ANON_TTL_SECONDS)
  }
  return session
}

async function eapiCall(apiPath, eapiEndpoint, payload) {
  const session = await getSession()
  const { json } = await rawEapiRequest(
    apiPath,
    eapiEndpoint,
    payload,
    session.cookies,
    session.deviceId,
  )
  return json
}

function normalizeCoverUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined
  const httpsUrl = rawUrl.replace(/^http:\/\//i, 'https://')
  if (httpsUrl.includes('param=')) return httpsUrl
  return `${httpsUrl}?param=1000y1000`
}

function normalizeDiscoverCoverUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined
  const httpsUrl = rawUrl.replace(/^http:\/\//i, 'https://')
  if (httpsUrl.includes('param=')) return httpsUrl
  return `${httpsUrl}?param=300y300`
}

function parsePublishTime(ts) {
  if (typeof ts !== 'number' || ts <= 0) return {}
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return {}
  const y = d.getUTCFullYear()
  if (y < 1900 || y > 2100) return {}
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return {
    year: y,
    release_date: `${y}-${m}-${day}`,
  }
}

async function searchSongs(keyword, limit) {
  const json = await eapiCall(
    '/api/search/song/list/page',
    '/eapi/search/song/list/page',
    {
      keyword,
      needCorrect: '1',
      channel: 'typing',
      offset: '0',
      scene: 'normal',
      total: 'true',
      limit: String(limit || 10),
    },
  )
  const resources =
    json && json.data && Array.isArray(json.data.resources)
      ? json.data.resources
      : []
  return resources
    .map((r) => (r && r.baseInfo ? r.baseInfo.simpleSongData : null))
    .filter(Boolean)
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
      const artists = Array.isArray(song.ar)
        ? song.ar
            .map((a) => (a && a.name ? a.name.trim() : ''))
            .filter(Boolean)
            .join(' / ')
        : undefined
      const album = song.al || {}
      const cover_url = normalizeCoverUrl(album.picUrl)
      const { year, release_date } = parsePublishTime(song.publishTime)
      const discNum = Number(song.cd)
      return {
        external_id: song.id != null ? String(song.id) : undefined,
        title: song.name || undefined,
        artist: artists || undefined,
        album: album.name || undefined,
        year,
        release_date,
        track_number:
          typeof song.no === 'number' && song.no > 0 ? song.no : undefined,
        disc_number:
          Number.isFinite(discNum) && discNum > 0 ? discNum : undefined,
        duration_seconds:
          typeof song.dt === 'number' && song.dt > 0
            ? song.dt / 1000
            : undefined,
        cover_url,
        cover_width: cover_url ? 1000 : undefined,
        cover_height: cover_url ? 1000 : undefined,
      }
    })

    return { candidates }
  },

  async searchLyrics(req) {
    let songId =
      typeof req.external_id === 'string' && /^\d+$/.test(req.external_id.trim())
        ? req.external_id.trim()
        : null
    let matchedTitle = req.title
    let matchedArtist = req.artist

    if (!songId) {
      const keyword = [req.title, req.artist].filter(Boolean).join(' ').trim()
      if (!keyword) return { candidates: [] }
      const songs = await searchSongs(keyword, 3)
      if (songs.length === 0 || songs[0].id == null) {
        return { candidates: [] }
      }
      songId = String(songs[0].id)
      matchedTitle = songs[0].name || matchedTitle
      if (Array.isArray(songs[0].ar) && songs[0].ar.length > 0) {
        matchedArtist = songs[0].ar.map((a) => a.name).join(' / ')
      }
    }

    const json = await eapiCall('/api/song/lyric/v1', '/eapi/song/lyric/v1', {
      id: songId,
      cp: 'false',
      lv: '-1',
      tv: '-1',
      rv: '-1',
      yv: '-1',
      ytv: '-1',
      yrv: '-1',
    })

    const yrcRaw =
      json && json.yrc && typeof json.yrc.lyric === 'string'
        ? json.yrc.lyric.trim()
        : ''
    const lrcRaw =
      json && json.lrc && typeof json.lrc.lyric === 'string'
        ? json.lrc.lyric.trim()
        : ''
    const tlyricRaw =
      json && json.tlyric && typeof json.tlyric.lyric === 'string'
        ? json.tlyric.lyric.trim()
        : ''
    const romaRaw =
      json && json.romalrc && typeof json.romalrc.lyric === 'string'
        ? json.romalrc.lyric.trim()
        : ''

    if (!yrcRaw && !lrcRaw) {
      return { candidates: [] }
    }

    const preferVerbatim = req.prefer_verbatim !== false
    const useYrc = preferVerbatim && Boolean(yrcRaw)
    const synced = lrcRaw || yrcToLrc(yrcRaw)

    return {
      candidates: [
        {
          id: songId,
          title: matchedTitle,
          artist: matchedArtist,
          format: useYrc ? 'yrc' : 'lrc',
          verbatim_lyrics: useYrc ? yrcRaw : undefined,
          synced_lyrics: synced || undefined,
          translated_lyrics: tlyricRaw || undefined,
          romanized_lyrics: romaRaw || undefined,
        },
      ],
    }
  },

  async getTopLists() {
    const json = await eapiCall('/api/toplist', '/eapi/toplist', {})
    const list = Array.isArray(json && json.list) ? json.list : []
    const official = []
    const featured = []
    for (const item of list) {
      if (!item || item.id == null) continue
      const mapped = {
        id: String(item.id),
        title: String(item.name || ''),
        description:
          typeof item.description === 'string' && item.description.trim()
            ? item.description.trim()
            : undefined,
        cover_url: normalizeDiscoverCoverUrl(item.coverImgUrl),
        update_frequency:
          typeof item.updateFrequency === 'string' &&
          item.updateFrequency.trim()
            ? item.updateFrequency.trim()
            : undefined,
        play_count:
          typeof item.playCount === 'number' && item.playCount > 0
            ? Math.floor(item.playCount)
            : undefined,
      }
      if (item.ToplistType) {
        official.push(mapped)
      } else {
        featured.push(mapped)
      }
    }
    const groups = []
    if (official.length > 0) groups.push({ title: '官方榜', items: official })
    if (featured.length > 0)
      groups.push({ title: '全球与特色榜', items: featured })
    return { groups }
  },

  async getTopListDetail(req) {
    return await fetchNeteasePlaylistDetail(req)
  },

  async getRecommendSheetTags() {
    const json = await eapiCall(
      '/api/playlist/catalogue',
      '/eapi/playlist/catalogue',
      {},
    )
    const categories = (json && json.categories) || {}
    const sub = Array.isArray(json && json.sub) ? json.sub : []
    const groupedMap = {}
    const pinned = []
    for (const entry of sub) {
      if (!entry || !entry.name) continue
      const tagItem = { id: String(entry.name), name: String(entry.name) }
      if (entry.hot && pinned.length < 10) {
        pinned.push(tagItem)
      }
      const catName =
        categories[String(entry.category)] ||
        categories[entry.category] ||
        '其他'
      if (!groupedMap[catName]) groupedMap[catName] = []
      groupedMap[catName].push(tagItem)
    }
    const groups = Object.entries(groupedMap).map(([title, tags]) => ({
      title,
      tags,
    }))
    return {
      pinned:
        pinned.length > 0
          ? pinned
          : ['华语', '流行', '摇滚', '民谣', '电子', '轻音乐', 'ACG', '日语'].map(
              (name) => ({ id: name, name }),
            ),
      groups,
    }
  },

  async getRecommendSheets(req) {
    const page = Math.max(1, Number(req && req.page) || 1)
    const limit = Math.min(50, Math.max(1, Number(req && req.limit) || 24))
    const offset = (page - 1) * limit
    const cat =
      req && typeof req.tag === 'string' && req.tag.trim()
        ? req.tag.trim()
        : '全部'
    const json = await eapiCall('/api/playlist/list', '/eapi/playlist/list', {
      cat,
      order: 'hot',
      limit: String(limit),
      offset: String(offset),
      total: 'true',
    })
    const raw = Array.isArray(json && json.playlists) ? json.playlists : []
    const sheets = raw
      .filter((p) => p && p.id != null)
      .map((p) => ({
        id: String(p.id),
        title: String(p.name || ''),
        description:
          typeof p.description === 'string' && p.description.trim()
            ? p.description.trim()
            : undefined,
        artist:
          p.creator && typeof p.creator.nickname === 'string'
            ? p.creator.nickname
            : undefined,
        cover_url: normalizeDiscoverCoverUrl(p.coverImgUrl),
        play_count:
          typeof p.playCount === 'number' && p.playCount > 0
            ? Math.floor(p.playCount)
            : undefined,
        track_count:
          typeof p.trackCount === 'number' && p.trackCount > 0
            ? Math.floor(p.trackCount)
            : undefined,
      }))
    return {
      sheets,
      has_more: Boolean(json && json.more) && sheets.length >= limit,
    }
  },

  async getSheetDetail(req) {
    return await fetchNeteasePlaylistDetail(req)
  },
}

async function fetchNeteasePlaylistDetail(req) {
  const page = Math.max(1, Number(req && req.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req && req.limit) || 50))
  const json = await eapiCall(
    '/api/v6/playlist/detail',
    '/eapi/v6/playlist/detail',
    {
      id: String(req.id),
      n: '200',
      s: '0',
    },
  )
  const pl = (json && json.playlist) || {}
  const allTracks = Array.isArray(pl.tracks) ? pl.tracks : []
  const start = (page - 1) * limit
  const slice = allTracks.slice(start, start + limit)
  const tracks = slice
    .filter((s) => s && s.id != null)
    .map((s) => ({
      id: String(s.id),
      title: String(s.name || ''),
      artist: Array.isArray(s.ar)
        ? s.ar
            .map((a) => (a && a.name ? a.name.trim() : ''))
            .filter(Boolean)
            .join(' / ')
        : undefined,
      album: s.al && s.al.name ? String(s.al.name) : undefined,
      duration_seconds:
        typeof s.dt === 'number' && s.dt > 0 ? s.dt / 1000 : undefined,
      cover_url: normalizeDiscoverCoverUrl(s.al && s.al.picUrl),
    }))
  return {
    id: String(pl.id != null ? pl.id : req.id),
    title: String(pl.name || ''),
    description:
      typeof pl.description === 'string' && pl.description.trim()
        ? pl.description.trim()
        : undefined,
    artist:
      pl.creator && typeof pl.creator.nickname === 'string'
        ? pl.creator.nickname
        : undefined,
    cover_url: normalizeDiscoverCoverUrl(pl.coverImgUrl),
    play_count:
      typeof pl.playCount === 'number' && pl.playCount > 0
        ? Math.floor(pl.playCount)
        : undefined,
    tracks,
    has_more: start + slice.length < allTracks.length,
  }
}
