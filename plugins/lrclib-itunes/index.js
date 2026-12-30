// @ts-check
/// <reference path="../../types/melo-plugin.d.ts" />

const UA = 'MeloPlugin/0.1.0 (https://github.com/mudssky/melo)'

function upgradeArtwork(url) {
  if (!url || typeof url !== 'string') return undefined
  return url.replace(/\/\d+x\d+bb\./i, '/1000x1000bb.')
}

function parseReleaseDate(iso) {
  if (!iso || typeof iso !== 'string') return {}
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  if (!m) return {}
  const release_date = m[1]
  const year = Number(release_date.slice(0, 4))
  return {
    release_date,
    year: Number.isFinite(year) && year > 1900 ? year : undefined,
  }
}

function buildQueryString(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v).trim())}`)
    .join('&')
}

async function fetchJson(url) {
  const resp = await melo.http.fetch({
    url,
    method: 'GET',
    headers: {
      'User-Agent': UA,
      Accept: 'application/json',
    },
    timeout_ms: 10000,
  })
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} from ${url}`)
  }
  return JSON.parse(resp.body)
}

/** @type {import('../../types/melo-plugin').MeloPlugin} */
globalThis.meloPlugin = {
  async scrapeMetadata(req) {
    const terms = [req.title, req.artist, req.album]
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
      .trim()
    if (!terms) {
      return { candidates: [] }
    }

    const countryCfg = melo.config.get('country')
    const primaryCountry =
      typeof countryCfg === 'string' && /^[a-z]{2}$/i.test(countryCfg)
        ? countryCfg.toLowerCase()
        : 'hk'

    const countriesToTry =
      primaryCountry === 'us' ? ['us'] : [primaryCountry, 'us']
    let results = []
    for (const country of countriesToTry) {
      const qs = buildQueryString({
        term: terms,
        media: 'music',
        entity: 'song',
        country,
        limit: 10,
      })
      const data = await fetchJson(`https://itunes.apple.com/search?${qs}`)
      if (Array.isArray(data.results) && data.results.length > 0) {
        results = data.results
        break
      }
    }

    const candidates = results.map((item) => {
      const { release_date, year } = parseReleaseDate(item.releaseDate)
      const cover_url = upgradeArtwork(item.artworkUrl100 || item.artworkUrl60)
      return {
        external_id: item.trackId != null ? String(item.trackId) : undefined,
        title: item.trackName || undefined,
        artist: item.artistName || undefined,
        album: item.collectionName || undefined,
        album_artist: item.collectionArtistName || item.artistName || undefined,
        year,
        release_date,
        genre: item.primaryGenreName || undefined,
        track_number:
          typeof item.trackNumber === 'number' && item.trackNumber > 0
            ? item.trackNumber
            : undefined,
        disc_number:
          typeof item.discNumber === 'number' && item.discNumber > 0
            ? item.discNumber
            : undefined,
        duration_seconds:
          typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0
            ? item.trackTimeMillis / 1000
            : undefined,
        cover_url,
        cover_width: cover_url ? 1000 : undefined,
        cover_height: cover_url ? 1000 : undefined,
      }
    })

    return { candidates }
  },

  async searchLyrics(req) {
    const title = (req.title || '').trim()
    const artist = (req.artist || '').trim()
    const album = (req.album || '').trim()
    if (!title) {
      return { candidates: [] }
    }

    let list = []
    const structuredQs = buildQueryString({
      track_name: title,
      artist_name: artist || undefined,
      album_name: album || undefined,
    })
    try {
      const res = await fetchJson(`https://lrclib.net/api/search?${structuredQs}`)
      if (Array.isArray(res)) list = res
    } catch (err) {
      melo.log('warn', `lrclib structured search failed: ${err.message}`)
    }

    if (list.length === 0) {
      const fallbackQs = buildQueryString({
        q: [title, artist].filter(Boolean).join(' '),
      })
      const res = await fetchJson(`https://lrclib.net/api/search?${fallbackQs}`)
      if (Array.isArray(res)) list = res
    }

    // 若提供了目标时长，优先将时长最接近且带同步歌词的结果排在前面
    const targetDur =
      typeof req.duration_seconds === 'number' && req.duration_seconds > 0
        ? req.duration_seconds
        : null

    const ranked = list
      .filter((item) => item && (item.syncedLyrics || item.plainLyrics))
      .map((item) => {
        const hasSynced = Boolean(item.syncedLyrics && item.syncedLyrics.trim())
        const durDiff =
          targetDur != null && typeof item.duration === 'number'
            ? Math.abs(item.duration - targetDur)
            : 999
        return { item, hasSynced, durDiff }
      })
      .sort((a, b) => {
        if (a.hasSynced !== b.hasSynced) return a.hasSynced ? -1 : 1
        return a.durDiff - b.durDiff
      })
      .slice(0, 5)

    const candidates = ranked.map(({ item }) => {
      const synced =
        typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim()
          ? item.syncedLyrics.trim()
          : undefined
      const plain =
        typeof item.plainLyrics === 'string' && item.plainLyrics.trim()
          ? item.plainLyrics.trim()
          : undefined
      return {
        id: item.id != null ? String(item.id) : undefined,
        title: item.trackName || title,
        artist: item.artistName || artist || undefined,
        format: synced ? 'lrc' : 'plain',
        synced_lyrics: synced,
        plain_lyrics: plain,
      }
    })

    return { candidates }
  },
}
