// The AI Sidebar's Markdown (app/lib/ai-markdown.ts): GitHub-flavored Markdown as HTML. Links to the
// user's things and to pages render as links; anything else stays text, and HTML never runs.

import { describe, it, expect } from 'vitest'
import { mdToHtml } from '../../app/lib/ai-markdown'

// markdown-it puts a newline after block tags and <br>; the tests compare without them.
const md = (text) => mdToHtml(text).replace(/\n(?=<)|(?<=>)\n/g, '')

describe('mdToHtml links', () => {
  it('links a Note the AI wrote', () => {
    expect(md('Saved [Groceries](nomad://notes/0abc123de-x1y2z3).')).toBe(
      '<p>Saved <a href="nomad://notes/0abc123de-x1y2z3" title="nomad://notes/0abc123de-x1y2z3">Groceries</a>.</p>'
    )
  })

  it('links bare page URLs and leaves sentence punctuation out', () => {
    expect(md('See hyper://blog/posts/x/, then (https://example.com/a?b=1&c=2).')).toBe(
      '<p>See <a href="hyper://blog/posts/x/" title="hyper://blog/posts/x/">hyper://blog/posts/x/</a>, then ' +
        '(<a href="https://example.com/a?b=1&amp;c=2" title="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a>).</p>'
    )
  })

  it('opens a nomad:// link as Nomad builds it', () => {
    expect(md('[Reader](nomad://reader/?subscribe=https://evil.example/f)')).toContain('href="nomad://reader/"')
    expect(md('[Job](nomad://library/jobs?id=job-abc123-xyz)')).toContain('href="nomad://library/jobs?id=job-abc123-xyz"')
    expect(md('See nomad://notes/abc-1.')).toContain('<a href="nomad://notes/abc-1"')
  })

  it('keeps other links as text', () => {
    expect(md('[click](javascript:alert(1))')).not.toContain('<a')
    expect(md('[x](nomad://settings)')).toBe('<p>[x](nomad://settings)</p>')
    expect(md('[x](data:text/html,hi)')).not.toContain('<a')
    expect(md('nomad://settings and <nomad://settings>')).toBe('<p>nomad://settings and nomad://settings</p>')
    expect(md('Mail me@example.com or example.com')).toBe('<p>Mail me@example.com or example.com</p>')
  })

  it('escapes what goes in the link', () => {
    const html = md('[<b>x</b>](https://example.com/"onmouseover="alert(1))')
    expect(html).not.toMatch(/<a [^>]*"onmouseover/)
    expect(html).toContain('href="https://example.com/%22onmouseover=%22alert(1)"')
    expect(md('[x](https://example.com/a"b)')).not.toContain('a"b')
  })

  it('keeps emphasis out of URLs and links out of code', () => {
    expect(md('**[Plan](nomad://notes/abc-1)**')).toContain('<strong><a href="nomad://notes/abc-1"')
    expect(md('https://example.com/*a*/b')).toContain('href="https://example.com/*a*/b"')
    expect(md('`[x](https://example.com/)`')).toBe('<p><code>[x](https://example.com/)</code></p>')
  })

  it('links in lists and headings', () => {
    expect(md('- [A](nomad://notes/a-1)\n- [B](nomad://notes/b-2)')).toBe(
      '<ul><li><a href="nomad://notes/a-1" title="nomad://notes/a-1">A</a></li>' +
        '<li><a href="nomad://notes/b-2" title="nomad://notes/b-2">B</a></li></ul>'
    )
    expect(md('## See [A](nomad://notes/a-1)')).toContain('<h2>See <a href="nomad://notes/a-1"')
  })

  it("shows a picture as a link to it, never loads it", () => {
    expect(md('![A cat](https://example.com/cat.png)')).toBe(
      '<p><a href="https://example.com/cat.png" title="https://example.com/cat.png">A cat</a></p>'
    )
    expect(md('![x](javascript:alert(1))')).not.toContain('<a')
    expect(md('![x](https://example.com/x.png)')).not.toContain('<img')
  })
})

describe('mdToHtml GitHub-flavored Markdown', () => {
  it('draws a table, with its column alignment', () => {
    const html = md('| Item | Price |\n| :--- | ---: |\n| Tea | **$3** |\n| Cake | $5 |')
    expect(html).toBe(
      '<div class="md-table"><table><thead><tr><th style="text-align:left">Item</th>' +
        '<th style="text-align:right">Price</th></tr></thead><tbody>' +
        '<tr><td style="text-align:left">Tea</td><td style="text-align:right"><strong>$3</strong></td></tr>' +
        '<tr><td style="text-align:left">Cake</td><td style="text-align:right">$5</td></tr></tbody></table></div>'
    )
  })

  it('keeps a <br> in a table cell', () => {
    expect(md('| A |\n| - |\n| one<br>two<br/>three |')).toContain('<td>one<br>two<br>three</td>')
    // and its own line break after it is not a second one
    expect(mdToHtml('one<br>\ntwo')).toBe('<p>one<br>\ntwo</p>')
  })

  it('draws task lists', () => {
    expect(md('- [ ] Buy milk\n- [x] Call Sam')).toBe(
      '<ul class="tasks"><li class="task"><span class="task-box far fa-fw fa-square" role="img" aria-label="Not done"></span> Buy milk</li>' +
        '<li class="task"><span class="task-box done fas fa-fw fa-check-square" role="img" aria-label="Done"></span> Call Sam</li></ul>'
    )
    // Only at the start of an item.
    expect(md('- a [ ] b')).toBe('<ul><li>a [ ] b</li></ul>')
  })

  it('draws strikethrough, emphasis and inline code', () => {
    expect(md('~~old~~ **bold** *it* ***both*** `x < y`')).toBe(
      '<p><s>old</s> <strong>bold</strong> <em>it</em> <em><strong>both</strong></em> <code>x &lt; y</code></p>'
    )
  })

  it('draws nested and numbered lists', () => {
    expect(md('1. One\n2. Two\n   - a\n   - b\n3. Three')).toBe(
      '<ol><li>One</li><li>Two<ul><li>a</li><li>b</li></ul></li><li>Three</li></ol>'
    )
    expect(md('3. Three\n4. Four')).toContain('<ol start="3">')
  })

  it('draws headings, quotes, rules and code blocks', () => {
    expect(md('#### Four\n##### Five')).toBe('<h4>Four</h4><h5>Five</h5>')
    expect(md('> Quoted\n> **text**')).toBe('<blockquote><p>Quoted<br><strong>text</strong></p></blockquote>')
    expect(md('a\n\n---\n\nb')).toBe('<p>a</p><hr><p>b</p>')
    expect(md('```js\nif (a < b) {}\n```')).toBe('<pre><code class="language-js">if (a &lt; b) {}</code></pre>')
  })

  it('keeps a line break inside a paragraph', () => {
    expect(md('one\ntwo')).toBe('<p>one<br>two</p>')
  })
})

describe('mdToHtml HTML in an answer', () => {
  it('keeps bare inline tags that are closed', () => {
    expect(md('H<sub>2</sub>O and E=mc<sup>2</sup>, press <kbd>Ctrl</kbd>')).toBe(
      '<p>H<sub>2</sub>O and E=mc<sup>2</sup>, press <kbd>Ctrl</kbd></p>'
    )
  })

  it('shows any other HTML as text', () => {
    expect(md('<img src=x onerror=alert(1)>')).not.toContain('<img')
    expect(md('Hi <script>alert(1)</script>')).toBe('<p>Hi &lt;script&gt;alert(1)&lt;/script&gt;</p>')
    expect(md('<b onclick="x()">x</b>')).not.toMatch(/<b[ >]/)
    expect(md('<a href="javascript:x()">x</a>')).not.toContain('<a')
    expect(md('<div>\n**x**\n</div>')).not.toContain('<div')
    expect(md('<iframe src="https://example.com"></iframe>')).not.toContain('<iframe')
  })

  it('leaves an unclosed or stray tag as text', () => {
    expect(md('<b>never closed')).toBe('<p>&lt;b&gt;never closed</p>')
    expect(md('stray </i> close')).toBe('<p>stray &lt;/i&gt; close</p>')
    // A tag can't be closed in another paragraph.
    expect(md('<b>one\n\ntwo</b>')).toBe('<p>&lt;b&gt;one</p><p>two&lt;/b&gt;</p>')
  })

  it('escapes text and attributes', () => {
    expect(md('a & b < c > d "e"')).toBe('<p>a &amp; b &lt; c &gt; d &quot;e&quot;</p>')
    expect(md('```"><script>\n```')).not.toContain('<script')
  })
})
