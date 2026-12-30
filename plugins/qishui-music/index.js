// @ts-check
/// <reference path="../../types/melo-plugin.d.ts" />

const PLATFORM_SEARCH_URL =
  'https://open.douyin.com/api/luna/v1/platform/search/'
const PLATFORM_TOKEN_URL =
  'https://open.qishui.com/api/luna/v1/platform/client/token/get/'
const SEO_TRACK_URL = 'https://beta-luna.douyin.com/luna/h5/seo_track'

const SDK_UA = 'LunaOpenSDK/1.0.10'
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const DEVICE_ID_CACHE_KEY = 'qishui:device_id:v1'
const TOKEN_CACHE_KEY = 'qishui:client_token:v1'

function formatLrcTimestamp(ms) {
  const safe = Math.max(0, Math.floor(ms))
  const minutes = Math.floor(safe / 60000)
  const seconds = Math.floor((safe % 60000) / 1000)
  const centis = Math.floor((safe % 1000) / 10)
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`
}

function krcToLrc(krc) {
  if (!krc || typeof krc !== 'string') return undefined
  const out = []
  for (const rawLine of krc.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^\[\d{2}:\d{2}\.\d{2,3}\]/.test(line)) {
      out.push(line)
      continue
    }
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line)
    if (!m) continue
    const startMs = Number(m[1])
    const body = m[3].replace(/<\d+,\d+,\d+>/g, '').trim()
    if (body) {
      out.push(`${formatLrcTimestamp(startMs)}${body}`)
    }
  }
  return out.length > 0 ? out.join('\n') : undefined
}

async function getDeviceId() {
  const cached = await melo.cache.get(DEVICE_ID_CACHE_KEY)
  if (cached && /^7\d{18}$/.test(cached)) {
    return cached
  }
  const hex = melo.crypto.randomHex(18)
  let digits = '7'
  for (let i = 0; i < 18; i++) {
    const byteVal = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    digits += String(byteVal % 10)
  }
  await melo.cache.set(DEVICE_ID_CACHE_KEY, digits, 30 * 24 * 3600)
  return digits
}

function buildPlatformQuery(deviceId) {
  const nonceHex = melo.crypto.randomHex(4)
  const nonce = String(parseInt(nonceHex, 16) % 1000000000)
  const params = {
    aid: '765213',
    app_id: '765213',
    app_name: 'byte_autoservice_lite',
    version_code: '100010',
    version_name: '1.0.10',
    channel: 'bydSong',
    sdk_aid: '753999',
    caller_name: 'luna_open_sdk',
    sdk_version_code: '100000100',
    sdk_version_name: '0.0.1',
    sdk_channel: 'Test',
    vehicle_type: 'BYD',
    device_brand: 'BYD',
    device_type: 'BYD',
    device_platform: 'android',
    resolution: '1920x1080',
    os_version: '13',
    ac: 'wifi',
    device_id: deviceId,
    did: deviceId,
    iid: deviceId,
    vehicle_id: `qishui-${deviceId}`,
    _timestamp: String(Math.floor(Date.now() / 1000)),
    _nonce: nonce,
  }
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
}

async function getClientToken(deviceId) {
  const cached = await melo.cache.get(TOKEN_CACHE_KEY)
  if (cached) return cached

  try {
    const resp = await melo.http.fetch({
      url: `${PLATFORM_TOKEN_URL}?${buildPlatformQuery(deviceId)}&trigger_type=cold_start`,
      method: 'GET',
      headers: {
        'User-Agent': SDK_UA,
        Accept: 'application/json',
      },
      timeout_ms: 8000,
    })
    if (resp.ok) {
      const json = JSON.parse(resp.body)
      const token =
        (json && json.client_token) ||
        (json && json.data && json.data.client_token) ||
        ''
      if (token) {
        await melo.cache.set(TOKEN_CACHE_KEY, token, 12 * 3600)
        return token
      }
    }
  } catch (err) {
    melo.log('warn', `qishui client token skipped: ${err.message}`)
  }
  return null
}

function buildCoverUrl(urlCover) {
  if (!urlCover || typeof urlCover !== 'object') return undefined
  const urls = Array.isArray(urlCover.urls) ? urlCover.urls : []
  const uri = typeof urlCover.uri === 'string' ? urlCover.uri : ''
  if (urls.length === 0 || !uri) return undefined
  const base = String(urls[0]).replace(/^http:\/\//i, 'https://')
  return `${base}${uri}~c5_720x720.jpg`
}

function parseEpochSeconds(sec) {
  if (typeof sec !== 'number' || sec <= 0) return {}
  const d = new Date(sec * 1000)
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

async function searchTracks(keyword) {
  const deviceId = await getDeviceId()
  const token = await getClientToken(deviceId)
  const searchId = melo.crypto.uuid()

  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': SDK_UA,
    Accept: 'application/json',
  }
  if (token) {
    headers['access-token'] = token
  }

  const resp = await melo.http.fetch({
    url: `${PLATFORM_SEARCH_URL}?${buildPlatformQuery(deviceId)}`,
    method: 'POST',
    headers,
    body: JSON.stringify({
      q: keyword,
      cursor: '0',
      search_id: searchId,
      from_search_id: searchId,
      search_method: 'input',
      search_type: 'track',
      search_scene: 'normal',
      scene_name: 'search',
      ab_param: '',
      last_viewed_media: {},
      common_params: {},
    }),
    timeout_ms: 10000,
  })
  if (!resp.ok) {
    throw new Error(`qishui search HTTP ${resp.status}`)
  }

  const json = JSON.parse(resp.body)
  const groups =
    (json && json.data && Array.isArray(json.data.result_groups)
      ? json.data.result_groups
      : json && Array.isArray(json.result_groups)
        ? json.result_groups
        : []) || []

  const tracks = []
  for (const group of groups) {
    const items = group && Array.isArray(group.data) ? group.data : []
    for (const item of items) {
      const entity = item && item.entity ? item.entity : item
      const track = entity && entity.track ? entity.track : null
      if (!track) continue
      const base = track.base_info || track
      const id = base.id || (entity && entity.id)
      if (!id) continue
      tracks.push({
        id: String(id),
        base,
        related: track.related_info || {},
        display: track.display_info || {},
      })
    }
  }
  return tracks.slice(0, 10)
}

async function fetchSeoTrack(trackId) {
  const resp = await melo.http.fetch({
    url: `${SEO_TRACK_URL}?device_platform=web&track_id=${encodeURIComponent(trackId)}`,
    method: 'GET',
    headers: {
      'User-Agent': WEB_UA,
      Accept: 'application/json',
    },
    timeout_ms: 10000,
  })
  if (!resp.ok) {
    throw new Error(`qishui seo_track HTTP ${resp.status}`)
  }
  return JSON.parse(resp.body)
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

    const tracks = await searchTracks(keyword)
    const candidates = tracks.map(({ id, base, related, display }) => {
      const artistLinks = Array.isArray(related.artist_links)
        ? related.artist_links
        : Array.isArray(base.artists)
          ? base.artists
          : []
      const artists = artistLinks
        .map((a) => (a && a.name ? a.name.trim() : ''))
        .filter(Boolean)
        .join(' / ')
      const album = related.album_link || base.album || {}
      const cover_url = buildCoverUrl(
        display.cover_url || album.url_cover || base.url_cover,
      )
      const { year, release_date } = parseEpochSeconds(
        album.release_date || base.time_published,
      )
      const durMs =
        typeof base.duration_ms === 'number'
          ? base.duration_ms
          : typeof base.duration === 'number'
            ? base.duration
            : 0
      const makers = base.song_maker_team || {}
      const joinNames = (arr) =>
        Array.isArray(arr)
          ? arr
              .map((x) => (typeof x === 'string' ? x : x && x.name ? x.name : ''))
              .filter(Boolean)
              .join(' / ') || undefined
          : undefined
      return {
        external_id: id,
        title: base.name || undefined,
        artist: artists || undefined,
        album: album.name || undefined,
        year,
        release_date,
        duration_seconds: durMs > 0 ? durMs / 1000 : undefined,
        composer: joinNames(makers.composers),
        lyricist: joinNames(makers.lyricists),
        cover_url,
        cover_width: cover_url ? 720 : undefined,
        cover_height: cover_url ? 720 : undefined,
      }
    })

    return { candidates }
  },

  async searchLyrics(req) {
    let trackId =
      typeof req.external_id === 'string' && req.external_id.trim()
        ? req.external_id.trim()
        : null
    let matchedTitle = req.title
    let matchedArtist = req.artist

    if (!trackId) {
      const keyword = [req.title, req.artist].filter(Boolean).join(' ').trim()
      if (!keyword) return { candidates: [] }
      const tracks = await searchTracks(keyword)
      if (tracks.length === 0) return { candidates: [] }
      trackId = tracks[0].id
      matchedTitle = tracks[0].base.name || matchedTitle
      const artistLinks = Array.isArray(tracks[0].related.artist_links)
        ? tracks[0].related.artist_links
        : []
      if (artistLinks.length > 0) {
        matchedArtist = artistLinks.map((a) => a.name).filter(Boolean).join(' / ')
      }
    }

    const seo = await fetchSeoTrack(trackId)
    const lyricObj =
      (seo && seo.lyric) || (seo && seo.data && seo.data.lyric) || null
    const content =
      lyricObj && typeof lyricObj.content === 'string'
        ? lyricObj.content.trim()
        : ''
    if (!content) {
      return { candidates: [] }
    }

    const translations =
      lyricObj && lyricObj.translations && typeof lyricObj.translations === 'object'
        ? lyricObj.translations
        : {}
    const cnTrans =
      typeof translations.cn === 'string' && translations.cn.trim()
        ? translations.cn.trim()
        : typeof translations.zh === 'string' && translations.zh.trim()
          ? translations.zh.trim()
          : undefined

    const isKrcVerbatim = /\[\d+,\d+\]<\d+,\d+,\d+>/.test(content)
    const preferVerbatim = req.prefer_verbatim !== false
    const synced = isKrcVerbatim ? krcToLrc(content) : content

    return {
      candidates: [
        {
          id: trackId,
          title: matchedTitle,
          artist: matchedArtist,
          format: isKrcVerbatim && preferVerbatim ? 'krc' : 'lrc',
          verbatim_lyrics:
            isKrcVerbatim && preferVerbatim ? content : undefined,
          synced_lyrics: synced || undefined,
          translated_lyrics: cnTrans,
        },
      ],
    }
  },
}
