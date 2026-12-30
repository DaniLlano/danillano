import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const USER = 'DaniLlano'

export const MAX_DISPLAYED = 6
export const MAX_FEATURED = 3

const START = '<!-- CONTRIBUTIONS:START -->'
const END = '<!-- CONTRIBUTIONS:END -->'

const HISTORY =
  '[View all my merged pull requests →]' +
  '(https://github.com/search?q=author%3ADaniLlano+is%3Apr+is%3Amerged&type=pullrequests)'

const PROJECT_NAMES = {
  'laaielichter/ai-edit-studio': 'AI Edit Studio',
  'avenx-js/avenx-js': 'Avenx',
  'openng-org/optimus-ui': 'Optimus UI'
}

const README = new URL('../README.md', import.meta.url)
const CONFIG = new URL('./contributions.json', import.meta.url)

function check(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

function escapeMarkdown(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_[\]{}|])/g, '\\$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function validateMarkers(markdown) {
  check(
    markdown.split(START).length === 2 &&
    markdown.split(END).length === 2 &&
    markdown.indexOf(START) < markdown.indexOf(END),
    'README must contain exactly one correctly ordered marker pair.'
  )
}

export function summarize(pr, files = []) {
  const topics = [
    [/\breport(?:s|ing)?\b/i, 'reporting'],
    [/\bcli\b|command.line/i, 'the CLI'],
    [/\bmcp\b/i, 'MCP tooling'],
    [/\bpaginat/i, 'pagination'],
    [/\btype declarations?\b/i, 'type declarations'],
    [/\bdocs?\b|documentation/i, 'documentation'],
    [/\btests?\b/i, 'automated tests'],
    [/\bci\b/i, 'continuous integration'],
    [/\bvalidation\b/i, 'input validation'],
    [/\bapi\b/i, 'API functionality'],
    [/\baccessibility\b/i, 'accessibility'],
    [/\btranslations?\b/i, 'translations'],
    [/\bdependencies\b/i, 'dependencies'],
    [/\bbuild\b/i, 'the build configuration'],
    [/\bperformance\b/i, 'performance-related code'],
    [/\btypescript\b/i, 'TypeScript functionality'],
    [/\bconfiguration\b/i, 'project configuration']
  ]

  const title = (pr.title ?? '')
    .replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '')
    .trim()

  const bodyLine = (pr.body ?? '')
    .split(/\r?\n/)
    .slice(0, 15)
    .map(line => line.trim())
    .find(line =>
      /^(add|fix|update|improve|remove|support)\b/i.test(line)
    )

  for (const line of [title, bodyLine]) {
    if (!line) continue

    for (const [pattern, topic] of topics) {
      if (pattern.test(line)) {
        return `Updated ${topic}.`
      }
    }
  }

  const paths = files.map(file => file.filename ?? '')

  if (paths.some(path =>
    /(^|\/)tests?\/|\.(test|spec)\./i.test(path)
  )) {
    return 'Updated automated tests.'
  }

  if (paths.length && paths.every(path =>
    /\.mdx?$|^docs\//i.test(path)
  )) {
    return 'Updated project documentation.'
  }

  if (paths.some(path =>
    /^\.github\/workflows\//i.test(path)
  )) {
    return 'Updated GitHub Actions workflows.'
  }

  return 'Contributed a merged change.'
}

let lastSearch = 0

async function github(path) {
  const token = process.env.GITHUB_TOKEN

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'DaniLlano-profile-updater'
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    if (path.startsWith('/search/')) {
      const interval = token ? 2200 : 6200
      const remaining = interval - (Date.now() - lastSearch)

      if (remaining > 0) {
        await sleep(remaining)
      }

      lastSearch = Date.now()
    }

    const response = await fetch(
      `https://api.github.com${path}`,
      {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(30000)
      }
    )

    if (response.ok) {
      return response.json()
    }

    if (response.status >= 500 && attempt < 2) {
      await sleep(2000 * (attempt + 1))
      continue
    }

    throw new Error(
      `GitHub API returned HTTP ${response.status}. ` +
      'The existing README has been preserved.'
    )
  }

  throw new Error('GitHub API request failed.')
}

function newestFirst(a, b) {
  return b.date - a.date || a.key.localeCompare(b.key)
}

export async function findContributions(
  get = github,
  now = Date.now()
) {
  const found = new Map()

  const iso = seconds =>
    new Date(seconds * 1000).toISOString().slice(0, 19) + 'Z'

  async function scan(from, to) {
    const query = [
      `author:${USER}`,
      'is:pr',
      'is:merged',
      'is:public',
      `merged:${iso(from)}..${iso(to)}`
    ].join(' ')

    const ids = new Set()
    let total
    let count = 0

    for (let page = 1; ; page++) {
      const path =
        '/search/issues?q=' + encodeURIComponent(query) +
        `&sort=created&order=asc&per_page=100&page=${page}`

      const result = await get(path)

      check(
        result.incomplete_results === false &&
        Number.isInteger(result.total_count) &&
        result.total_count >= 0 &&
        Array.isArray(result.items),
        'GitHub returned incomplete search results.'
      )

      total ??= result.total_count

      check(
        total === result.total_count,
        'Search results changed during pagination. Retry later.'
      )

      if (total > 1000) {
        check(from < to, 'Too many results within one second.')

        const middle = Math.floor((from + to) / 2)

        await scan(from, middle)
        await scan(middle + 1, to)
        return
      }

      for (const item of result.items) {
        const match = item.repository_url?.match(
          /^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)$/
        )

        check(
          match &&
          Number.isSafeInteger(item.number) &&
          item.number > 0,
          'Unexpected GitHub pull request data.'
        )

        const repo = match[1]
        const owner = repo.split('/')[0]
        const key = `${repo.toLowerCase()}#${item.number}`

        ids.add(key)

        if (owner.toLowerCase() === USER.toLowerCase()) {
          continue
        }

        if (
          item.user?.login?.toLowerCase() !== USER.toLowerCase() ||
          item.repository?.private === true
        ) {
          continue
        }

        const date = Date.parse(item.pull_request?.merged_at)

        check(
          Number.isFinite(date),
          'Missing merge timestamp in search results.'
        )

        found.set(key, {
          repo,
          key,
          number: item.number,
          date
        })
      }

      count += result.items.length

      if (count >= total) {
        check(
          ids.size === total,
          'Duplicate or missing search results. Retry later.'
        )

        return
      }

      check(
        result.items.length === 100,
        'GitHub returned an incomplete page.'
      )
    }
  }

  await scan(0, Math.floor(now / 1000))

  return [...found.values()].sort(newestFirst)
}

export function selectContributions(rows, featured = []) {
  check(
    Array.isArray(featured) &&
    featured.length <= MAX_FEATURED &&
    featured.every(key =>
      typeof key === 'string' &&
      /^[\w.-]+\/[\w.-]+#\d+$/.test(key)
    ),
    `Use up to ${MAX_FEATURED} featured contributions.`
  )

  const byKey = new Map(
    rows.map(row => [row.key, row])
  )

  const selected = []

  // Select featured contributions in configured order.
  for (const key of featured) {
    const id = key.toLowerCase()

    if (byKey.has(id)) {
      selected.push(byKey.get(id))
      byKey.delete(id)
    }
  }

  // Fill remaining slots with the newest contributions.
  const recent = [...byKey.values()].sort(newestFirst)

  return [...selected, ...recent].slice(0, MAX_DISPLAYED)
}

export async function update(
  markdown,
  config,
  get = github,
  now = Date.now()
) {
  validateMarkers(markdown)

  const { featured, descriptions } = config

  check(
    Array.isArray(featured) &&
    descriptions &&
    typeof descriptions === 'object' &&
    !Array.isArray(descriptions),
    'Invalid contributions configuration.'
  )

  const rows = await findContributions(get, now)
  const selected = selectContributions(rows, featured)

  check(
    selected.length > 0,
    'No eligible contributions found. README preserved.'
  )

  const groups = new Map()

  for (const item of selected) {
    const root = `/repos/${item.repo}`
    const url = `https://github.com/${item.repo}`

    if (!groups.has(item.repo)) {
      const metadata = await get(root)

      check(
        metadata.private === false &&
        metadata.full_name === item.repo,
        'Could not verify public repository visibility.'
      )

      const name =
        PROJECT_NAMES[item.repo.toLowerCase()] ?? item.repo

      groups.set(item.repo, [
        `### [${escapeMarkdown(name)}](${url})`,
        ''
      ])
    }

    let description = descriptions[item.key]

    if (description !== undefined) {
      check(
        typeof description === 'string' &&
        description.trim().length > 0,
        'Invalid contribution description.'
      )
    } else {
      const path = `${root}/pulls/${item.number}`
      const pr = await get(path)

      check(
        pr.merged_at &&
        pr.user?.login?.toLowerCase() === USER.toLowerCase() &&
        pr.base?.repo?.private === false &&
        pr.base.repo.full_name === item.repo,
        'Could not verify public merged pull request.'
      )

      const files = await get(`${path}/files?per_page=100`)

      check(
        Array.isArray(files),
        'Unable to inspect changed files.'
      )

      description = summarize(pr, files)
    }

    groups.get(item.repo).push(
      `- [#${item.number}](${url}/pull/${item.number}) ` +
      escapeMarkdown(description)
    )
  }

  const newline = markdown.includes('\r\n') ? '\r\n' : '\n'

  const section = [...groups.values()]
    .map(group => group.join(newline))
    .concat(HISTORY)
    .join(newline + newline)

  const before = markdown.slice(
    0,
    markdown.indexOf(START) + START.length
  )

  const after = markdown.slice(markdown.indexOf(END))

  return before + newline + newline +
    section + newline + newline + after
}

async function main() {
  const markdown = await readFile(README, 'utf8')

  const config = JSON.parse(
    await readFile(CONFIG, 'utf8')
  )

  const result = await update(markdown, config)

  if (process.argv.includes('--preview')) {
    process.stdout.write(result)
    return
  }

  if (result === markdown) {
    console.log('README is already up to date.')
    return
  }

  const temporary = new URL(
    `../README.md.${process.pid}.tmp`,
    import.meta.url
  )

  try {
    await writeFile(temporary, result, {
      encoding: 'utf8',
      flag: 'wx'
    })

    await rename(temporary, README)
  } finally {
    await rm(temporary, { force: true })
  }

  console.log('Updated the contributions section.')
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}