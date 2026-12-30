import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_DISPLAYED,
  MAX_FEATURED,
  summarize,
  validateMarkers,
  findContributions,
  selectContributions,
  update
} from './update-contributions.mjs'

const START = '<!-- CONTRIBUTIONS:START -->'
const END = '<!-- CONTRIBUTIONS:END -->'

const markdown = [
  'Original introduction',
  START,
  'Previous contributions',
  END,
  'Original technologies'
].join('\n')

const emptyConfig = {
  featured: [],
  descriptions: {}
}

function item(repo, number, day = 1) {
  return {
    repository_url: `https://api.github.com/repos/${repo}`,
    number,
    user: { login: 'DaniLlano' },
    pull_request: {
      merged_at:
        '2026-01-' +
        String(day).padStart(2, '0') +
        'T00:00:00Z'
    }
  }
}

function mockApi(items) {
  return async path => {
    if (path.startsWith('/search/')) {
      return {
        incomplete_results: false,
        total_count: items.length,
        items
      }
    }

    if (path.includes('/files?')) {
      return [{ filename: 'src/example.test.ts' }]
    }

    if (path.includes('/pulls/')) {
      const repo = path.slice(7).split('/pulls/')[0]

      return {
        title: 'fix: resolve pagination errors',
        body: '',
        merged_at: '2026-01-01T00:00:00Z',
        user: { login: 'DaniLlano' },
        base: {
          repo: {
            private: false,
            full_name: repo
          }
        }
      }
    }

    return {
      private: false,
      full_name: path.slice(7)
    }
  }
}

function createRows(count = 10) {
  return Array.from({ length: count }, (_, index) => ({
    key: `org/repo#${index + 1}`,
    number: index + 1,
    date: index + 1
  }))
}

test('extracts a topic from a PR title', () => {
  assert.equal(
    summarize({ title: 'fix: prevent pagination errors' }),
    'Updated pagination.'
  )
})

test('uses the body when the title is generic', () => {
  assert.equal(
    summarize({
      title: 'Minor changes',
      body: 'Add new report filters'
    }),
    'Updated reporting.'
  )
})

test('uses changed files as a fallback', () => {
  assert.equal(
    summarize(
      { title: 'Small changes' },
      [{ filename: 'src/example.test.ts' }]
    ),
    'Updated automated tests.'
  )
})

test('does not publish arbitrary PR text', () => {
  const result = summarize({
    title: '<script>alert(1)</script>',
    body: 'token=private-data'
  })

  assert.equal(result, 'Contributed a merged change.')
  assert.doesNotMatch(result, /script|private-data/)
})

test('excludes personal, private and unrelated work', async () => {
  const rows = await findContributions(mockApi([
    item('external/project', 1),
    item('danillano/personal', 2),
    {
      ...item('external/private', 3),
      repository: { private: true }
    },
    {
      ...item('external/other', 4),
      user: { login: 'SomeoneElse' }
    }
  ]))

  assert.equal(rows.length, 1)
  assert.equal(rows[0].repo, 'external/project')
})

test('orders recent contributions by merge date', async () => {
  const rows = await findContributions(mockApi([
    item('external/project', 1, 1),
    item('external/project', 2, 3),
    item('external/project', 3, 2)
  ]))

  assert.deepEqual(
    rows.map(row => row.number),
    [2, 3, 1]
  )
})

test('selects three featured and three recent contributions', () => {
  const rows = createRows()

  const featured = [
    'org/repo#1',
    'org/repo#3',
    'org/repo#2'
  ]

  const result = selectContributions(rows, featured)

  assert.equal(result.length, MAX_DISPLAYED)

  assert.deepEqual(
    result.map(row => row.number),
    [1, 3, 2, 10, 9, 8]
  )
})

test('does not duplicate recent featured contributions', () => {
  const rows = createRows()

  const result = selectContributions(rows, [
    'org/repo#10',
    'org/repo#1',
    'org/repo#2'
  ])

  assert.deepEqual(
    result.map(row => row.number),
    [10, 1, 2, 9, 8, 7]
  )
})

test('fills missing featured slots with recent contributions', () => {
  const rows = createRows()

  const result = selectContributions(rows, [
    'org/repo#999'
  ])

  assert.equal(result.length, MAX_DISPLAYED)

  assert.deepEqual(
    result.map(row => row.number),
    [10, 9, 8, 7, 6, 5]
  )
})

test('rejects too many featured contributions', () => {
  const featured = Array.from(
    { length: MAX_FEATURED + 1 },
    (_, index) => `org/repo#${index + 1}`
  )

  assert.throws(() =>
    selectContributions(createRows(), featured)
  )
})

test('deduplicates selected contributions', () => {
  const row = {
    key: 'org/repo#1',
    number: 1,
    date: 1
  }

  assert.equal(
    selectContributions([row, row], []).length,
    1
  )
})

test('keeps descriptions independent from featured status', async () => {
  const get = mockApi([
    item('x/a', 1, 1),
    item('x/a', 2, 2),
    item('x/a', 3, 3),
    item('x/a', 4, 4),
    item('x/a', 5, 5),
    item('x/a', 6, 6),
    item('x/a', 7, 7)
  ])

  const config = {
    featured: ['x/a#1', 'x/a#2', 'x/a#3'],
    descriptions: {
      'x/a#1': 'First contribution.',
      'x/a#2': 'Second contribution.',
      'x/a#3': 'Third contribution.',
      'x/a#4': 'Fourth contribution.',
      'x/a#5': 'Fifth contribution.',
      'x/a#6': 'Sixth contribution.'
    }
  }

  const result = await update(markdown, config, get)

  assert.match(result, /First contribution/)
  assert.match(result, /Second contribution/)
  assert.match(result, /Third contribution/)
  assert.match(result, /Fifth contribution/)
  assert.match(result, /Sixth contribution/)
  assert.match(result, /\/pull\/7\)/)
  assert.doesNotMatch(result, /Fourth contribution/)
})

test('groups contributions and preserves surrounding content', async () => {
  const get = mockApi([
    item('x/a', 1),
    item('y/b', 2),
    item('x/a', 3)
  ])

  const config = {
    featured: ['x/a#3', 'y/b#2', 'x/a#1'],
    descriptions: {
      'x/a#3': 'Third contribution.',
      'y/b#2': 'Second contribution.',
      'x/a#1': 'First contribution.'
    }
  }

  const result = await update(markdown, config, get)

  assert.ok(result.startsWith('Original introduction'))
  assert.ok(result.endsWith('Original technologies'))
  assert.equal(result.match(/^### /gm).length, 2)

  assert.match(
    result,
    /Third contribution\.[\s\S]*First contribution\.[\s\S]*Second contribution\./
  )
})

test('produces identical output on repeated runs', async () => {
  const get = mockApi([item('external/project', 1)])

  const first = await update(markdown, emptyConfig, get)
  const second = await update(first, emptyConfig, get)

  assert.equal(first, second)
})

test('rejects missing, duplicated and reversed markers', () => {
  for (const value of [
    '',
    START,
    END,
    END + START,
    markdown + END,
    START + markdown
  ]) {
    assert.throws(() => validateMarkers(value))
  }
})

test('rejects incomplete results and API failures', async () => {
  await assert.rejects(
    update(markdown, emptyConfig, async () => ({
      incomplete_results: true,
      total_count: 0,
      items: []
    }))
  )

  await assert.rejects(
    update(markdown, emptyConfig, async () => {
      throw new Error('GitHub unavailable')
    })
  )

  await assert.rejects(
    update(markdown, emptyConfig, mockApi([]))
  )
})

test('refuses repositories that become private', async () => {
  const get = mockApi([item('external/project', 1)])

  await assert.rejects(
    update(markdown, emptyConfig, async path => {
      if (path.startsWith('/search/')) return get(path)

      return {
        private: true,
        full_name: 'external/project'
      }
    })
  )
})

test('retrieves additional search pages', async () => {
  const items = Array.from(
    { length: 101 },
    (_, index) => item('external/project', index + 1)
  )

  const result = await findContributions(async path => {
    const url = new URL(path, 'https://api.github.com')
    const page = Number(url.searchParams.get('page'))

    return {
      incomplete_results: false,
      total_count: 101,
      items: items.slice((page - 1) * 100, page * 100)
    }
  })

  assert.equal(result.length, 101)
})