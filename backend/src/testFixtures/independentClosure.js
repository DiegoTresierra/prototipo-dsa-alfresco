import assert from 'node:assert/strict'

export const registerFolder = '11111111-1234-4000-8000-555555555555'
export function simulateClosureFolder() {
  const nodes = new Map()
  const methods = []
  const state = { nextCreate: null, denyRead: false }
  let next = 0
  const paths = '/alfresco/api/-default-/public/alfresco/versions/1/nodes/'
  const metadata = n => ({ id: n.id, name: n.name, parentId: registerFolder, isFile: true, nodeType: 'cm:content' })
  const notFound = () => Response.json({}, { status: 404 })
  return {
    nodes, methods, state,
    async fetch(url, options) {
      const target = new URL(url)
      assert.ok(target.hostname.endsWith('.invalid'), 'no DEV calls from fixtures')
      const path = target.pathname
      if (path !== paths + registerFolder && path !== paths + registerFolder + '/children' &&
          !path.startsWith(paths + 'closure-fixture-')) return null
      methods.push(options.method)
      if (state.denyRead) return Response.json({}, { status: 403 })
      if (options.method === 'POST') {
        assert.equal(path, paths + registerFolder + '/children')
        assert.equal(target.searchParams.get('autoRename'), 'false')
        assert.equal(options.body.get('autoRename'), 'false')
        const name = options.body.get('name')
        assert.equal(options.body.get('nodeType'), 'cm:content')
        const content = await options.body.get('filedata').text()
        const apply = () => {
          if (nodes.has(name)) return Response.json({}, { status: 409 })
          const n = { id: 'closure-fixture-' + ++next, name, content }
          nodes.set(name, n)
          return Response.json({ entry: metadata(n) }, { status: 201 })
        }
        const fault = state.nextCreate
        state.nextCreate = null
        if (fault) return fault(apply, JSON.parse(content))
        return apply()
      }
      assert.equal(options.method, 'GET', 'the adapter never updates or deletes records')
      if (path.endsWith('/children')) {
        const skipCount = Number(target.searchParams.get('skipCount'))
        const entries = [...nodes.values()].slice(skipCount, skipCount + 1).map(n => ({ entry: metadata(n) }))
        return Response.json({ list: { entries, pagination: { skipCount, count: entries.length,
          totalItems: nodes.size, hasMoreItems: skipCount + entries.length < nodes.size } } })
      }
      if (path.endsWith(registerFolder)) {
        if (!target.searchParams.has('relativePath')) return Response.json({ entry: {
          id: registerFolder, isFolder: true, nodeType: 'cm:folder', allowableOperations: ['create'],
        } })
        const n = nodes.get(target.searchParams.get('relativePath'))
        return n ? Response.json({ entry: metadata(n) }) : notFound()
      }
      const id = path.split('/').at(-2)
      const content = [...nodes.values()].find(n => n.id === id)?.content
      return content ? new Response(content) : notFound()
    },
  }
}
