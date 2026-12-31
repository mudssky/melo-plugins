#!/usr/bin/env node
/**
 * 校验并打包 plugins/* 下的所有 Melo QuickJS 插件为可直接上传安装的 `.zip` 包，
 * 同时生成 `dist/plugins.json` 索引清单（含 SHA-256 校验值）。
 *
 * 用法：
 *   node scripts/pack.mjs          # 校验 + 打包到 dist/
 *   node scripts/pack.mjs --check  # 仅校验，不写出产物
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import zlib from 'node:zlib'

const ROOT_DIR = path.resolve(import.meta.dirname, '..')
const PLUGINS_DIR = path.join(ROOT_DIR, 'plugins')
const DIST_DIR = path.join(ROOT_DIR, 'dist')

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const CONFIG_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const ALLOWED_CAPABILITIES = new Set([
  'source',
  'lyrics',
  'metadata',
  'scrobbler',
  'playlist_import',
  'discover',
])
const ALLOWED_CONFIG_TYPES = new Set(['text', 'secret', 'select', 'boolean'])

const checkOnly = process.argv.includes('--check')

// 标准 IEEE 802.3 CRC-32 查找表
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * 构造纯标准 DEFLATE ZIP 字节流（零外部依赖，确定性时间戳 1980-01-01，兼容所有平台）。
 *
 * @param {Array<{ name: string, data: Buffer }>} entries
 * @returns {Buffer}
 */
function buildZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = entry.data
    const compressed = zlib.deflateRawSync(raw, { level: 9 })
    const useDeflate = compressed.length < raw.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? compressed : raw
    const checksum = crc32(raw)

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // signature
    localHeader.writeUInt16LE(20, 4) // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(0, 10) // mod time
    localHeader.writeUInt16LE(0x0021, 12) // mod date (1980-01-01)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // extra len

    localParts.push(localHeader, nameBuf, payload)

    // Central Directory Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // signature
    centralHeader.writeUInt16LE(0x0314, 4) // version made by (Unix, 2.0)
    centralHeader.writeUInt16LE(20, 6) // version needed
    centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0x0021, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(payload.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra len
    centralHeader.writeUInt16LE(0, 32) // comment len
    centralHeader.writeUInt16LE(0, 34) // disk number
    centralHeader.writeUInt16LE(0, 36) // internal attrs
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38) // external attrs (regular file 0644)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + payload.length
  }

  const centralDir = Buffer.concat(centralParts)
  const endRecord = Buffer.alloc(22)
  endRecord.writeUInt32LE(0x06054b50, 0) // EOCD signature
  endRecord.writeUInt16LE(0, 4)
  endRecord.writeUInt16LE(0, 6)
  endRecord.writeUInt16LE(entries.length, 8)
  endRecord.writeUInt16LE(entries.length, 10)
  endRecord.writeUInt32LE(centralDir.length, 12)
  endRecord.writeUInt32LE(offset, 16)
  endRecord.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, endRecord])
}

function collectFiles(baseDir, currentDir = baseDir) {
  const results = []
  const items = fs.readdirSync(currentDir, { withFileTypes: true })
  items.sort((a, b) => a.name.localeCompare(b.name))
  for (const item of items) {
    if (item.name === '.DS_Store' || item.name.startsWith('.')) {
      continue
    }
    const absPath = path.join(currentDir, item.name)
    if (item.isSymbolicLink()) {
      throw new Error(`插件目录禁止包含符号链接: ${absPath}`)
    }
    if (item.isDirectory()) {
      results.push(...collectFiles(baseDir, absPath))
    } else if (item.isFile()) {
      const rel = path.relative(baseDir, absPath).split(path.sep).join('/')
      results.push({ rel, absPath })
    }
  }
  return results
}

function validateDomainPattern(domain) {
  if (typeof domain !== 'string' || domain.trim() !== domain || !domain) {
    return '域名不能为空或包含首尾空白'
  }
  if (domain === '*' || domain === '*.*') {
    return '禁止使用全局通配符域名 *'
  }
  if (domain.includes('://') || domain.includes('/')) {
    return '只需填写主机名（不要包含协议或路径）'
  }
  const clean = domain.startsWith('*.') ? domain.slice(2) : domain
  if (!clean.includes('.') || !/^[a-z0-9.-]+$/i.test(clean)) {
    return `非法域名格式: ${domain}`
  }
  return null
}

function validatePlugin(pluginDirName) {
  const pluginDir = path.join(PLUGINS_DIR, pluginDirName)
  const manifestPath = path.join(pluginDir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`[${pluginDirName}] 缺少 manifest.json`)
  }

  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    throw new Error(`[${pluginDirName}] manifest.json 解析失败: ${err.message}`)
  }

  if (typeof manifest.id !== 'string' || !PLUGIN_ID_RE.test(manifest.id)) {
    throw new Error(`[${pluginDirName}] manifest.id 非法: ${manifest.id}`)
  }
  if (manifest.id !== pluginDirName) {
    throw new Error(
      `[${pluginDirName}] manifest.id (${manifest.id}) 必须与目录名一致`,
    )
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new Error(`[${pluginDirName}] manifest.name 不能为空`)
  }

  const entry = manifest.entry || 'index.js'
  if (
    typeof entry !== 'string' ||
    entry.includes('..') ||
    path.isAbsolute(entry) ||
    entry.includes('\\')
  ) {
    throw new Error(`[${pluginDirName}] manifest.entry 非法: ${entry}`)
  }
  const entryPath = path.join(pluginDir, entry)
  if (!fs.existsSync(entryPath)) {
    throw new Error(`[${pluginDirName}] 入口文件不存在: ${entry}`)
  }

  if (
    !Array.isArray(manifest.capabilities) ||
    manifest.capabilities.length === 0
  ) {
    throw new Error(`[${pluginDirName}] capabilities 必须为非空数组`)
  }
  for (const cap of manifest.capabilities) {
    if (!ALLOWED_CAPABILITIES.has(cap)) {
      throw new Error(`[${pluginDirName}] 未知 capability: ${cap}`)
    }
  }

  const domains = manifest.permissions?.domains ?? []
  if (!Array.isArray(domains)) {
    throw new Error(`[${pluginDirName}] permissions.domains 必须为数组`)
  }
  for (const d of domains) {
    const err = validateDomainPattern(d)
    if (err) {
      throw new Error(`[${pluginDirName}] permissions.domains 校验失败: ${err}`)
    }
  }

  if (manifest.config_schema != null) {
    if (!Array.isArray(manifest.config_schema)) {
      throw new Error(`[${pluginDirName}] config_schema 必须为数组`)
    }
    const seen = new Set()
    for (const field of manifest.config_schema) {
      if (typeof field.key !== 'string' || !CONFIG_KEY_RE.test(field.key)) {
        throw new Error(`[${pluginDirName}] config_schema.key 非法: ${field.key}`)
      }
      if (seen.has(field.key)) {
        throw new Error(`[${pluginDirName}] config_schema 存在重复键: ${field.key}`)
      }
      seen.add(field.key)
      if (!ALLOWED_CONFIG_TYPES.has(field.type)) {
        throw new Error(
          `[${pluginDirName}] config_schema.${field.key} 未知类型: ${field.type}`,
        )
      }
    }
  }

  // JS 语法预检（不执行业务代码，仅编译检查语法）
  const jsSource = fs.readFileSync(entryPath, 'utf8')
  try {
    new vm.Script(jsSource, { filename: `${pluginDirName}/${entry}` })
  } catch (err) {
    throw new Error(`[${pluginDirName}] ${entry} 语法错误: ${err.message}`)
  }

  const files = collectFiles(pluginDir)
  return { manifest, files, pluginDir }
}

function main() {
  if (!fs.existsSync(PLUGINS_DIR)) {
    throw new Error(`找不到 plugins 目录: ${PLUGINS_DIR}`)
  }

  const dirs = fs
    .readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort()

  if (dirs.length === 0) {
    throw new Error('plugins/ 目录下未找到任何插件')
  }

  if (!checkOnly) {
    fs.mkdirSync(DIST_DIR, { recursive: true })
  }

  const indexEntries = []

  for (const dirName of dirs) {
    const { manifest, files } = validatePlugin(dirName)
    const zipEntries = files.map((file) => ({
      name: `${manifest.id}/${file.rel}`,
      data: fs.readFileSync(file.absPath),
    }))

    if (checkOnly) {
      console.log(
        `[OK] ${manifest.id}@${manifest.version || '0.0.0'} (${files.length} files, caps=${manifest.capabilities.join(',')})`,
      )
      continue
    }

    const zipBuf = buildZip(zipEntries)
    const zipFileName = `${manifest.id}.zip`
    const zipOutPath = path.join(DIST_DIR, zipFileName)
    fs.writeFileSync(zipOutPath, zipBuf)

    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex')
    indexEntries.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version || '0.1.0',
      description: manifest.description || '',
      author: manifest.author || '',
      min_melo_version: manifest.min_melo_version || null,
      capabilities: manifest.capabilities,
      domains: manifest.permissions?.domains ?? [],
      file: zipFileName,
      size_bytes: zipBuf.length,
      sha256,
    })

    console.log(
      `[PACKED] dist/${zipFileName} (${zipBuf.length} bytes, sha256=${sha256.slice(0, 12)}…)`,
    )
  }

  if (!checkOnly) {
    const indexPath = path.join(DIST_DIR, 'plugins.json')
    fs.writeFileSync(
      indexPath,
      `${JSON.stringify(
        {
          schema_version: 1,
          plugins: indexEntries,
        },
        null,
        2,
      )}\n`,
    )
    console.log(`[INDEX]  dist/plugins.json (${indexEntries.length} plugins)`)
  }
}

try {
  main()
} catch (err) {
  console.error(`[ERROR] ${err.message}`)
  process.exit(1)
}
