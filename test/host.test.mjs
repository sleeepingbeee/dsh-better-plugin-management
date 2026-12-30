// 宿主端离线测试：纯逻辑（校验/解析/tag 匹配/更新说明服务）与 HTTP 路由。
// 全部外部网络请求都用注入的 fetchImpl 模拟，HTTP 服务监听 127.0.0.1:0，不访问外网、不占用固定端口。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NAME,
  ROUTE_PREFIX,
  isValidPackageName,
  isValidVersion,
  parseGitHubRepository,
  tagMatchesVersion,
  createReleaseNotesService,
} from '../lib/release-notes.js';
import pluginDefault, {
  name as pluginName,
  inject,
  createHandler,
  apply,
} from '../lib/index.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// ---------------------------------------------------------------------------
// 通用测试辅助
// ---------------------------------------------------------------------------

const NPM_URL = 'https://registry.npmjs.org/demo/1.2.3';
const GITHUB_URL = 'https://api.github.com/repos/acme/demo/releases?per_page=100';
const REPO_FIELD = { type: 'git', url: 'git+https://github.com/acme/demo.git' };
const REPO_OBJECT = {
  host: 'github.com',
  owner: 'acme',
  repo: 'demo',
  url: 'https://github.com/acme/demo',
};
const RELEASE_MATCH = {
  tag_name: 'v1.2.3',
  name: '1.2.3',
  draft: false,
  prerelease: false,
  html_url: 'https://github.com/acme/demo/releases/tag/v1.2.3',
  published_at: '2025-02-01T00:00:00Z',
  body: '## 更新\n- 修复问题',
};

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function manifestResponse(overrides = {}) {
  return jsonResponse({ name: 'demo', version: '1.2.3', repository: REPO_FIELD, ...overrides });
}

function namedError(name, message = 'aborted') {
  const error = new Error(message);
  error.name = name;
  return error;
}

// 按 URL 精确匹配/正则匹配的 fetch 模拟；记录每次调用的 URL、init 与 Headers 视图。
function routeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const record = { url: String(url), init, headers: new Headers(init.headers ?? {}) };
    calls.push(record);
    for (const route of routes) {
      const matched =
        typeof route.match === 'string'
          ? record.url === route.match
          : route.match.test(record.url);
      if (!matched) continue;
      return typeof route.respond === 'function'
        ? route.respond(record, calls)
        : route.respond;
    }
    throw new Error(`未预期的请求: ${record.url}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function serviceWith(routes, options = {}) {
  const fetchImpl = Array.isArray(routes) ? routeFetch(routes) : routes;
  const service = createReleaseNotesService({ fetchImpl, env: {}, now: () => 1000, ...options });
  return { service, fetchImpl };
}

// 每个版本都能在同一个 Releases 列表里命中对应 tag 的 fetch 模拟。
function createVersionedFetch() {
  const versions = ['1.0.0', '1.0.1', '1.0.2', '1.0.3'];
  const counts = new Map();
  const fetchImpl = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.hostname === 'registry.npmjs.org') {
      const version = parsed.pathname.split('/').pop();
      counts.set(version, (counts.get(version) ?? 0) + 1);
      return jsonResponse({ name: 'demo', version, repository: REPO_FIELD });
    }
    if (parsed.hostname === 'api.github.com') {
      return jsonResponse(
        versions.map((version) => ({
          tag_name: `v${version}`,
          name: `v${version}`,
          draft: false,
          prerelease: false,
          html_url: `https://github.com/acme/demo/releases/tag/v${version}`,
          published_at: null,
          body: `notes ${version}`,
        })),
      );
    }
    throw new Error(`未预期请求: ${url}`);
  };
  return { fetchImpl, counts };
}

function createFakeResponse() {
  return {
    statusCode: null,
    headers: null,
    body: '',
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(chunk = '') {
      if (chunk) this.body += chunk;
      this.writableEnded = true;
    },
  };
}

// ---------------------------------------------------------------------------
// 一、包名与版本校验
// ---------------------------------------------------------------------------

test('isValidPackageName 接受合法 npm 包名并拒绝路径穿越/编码斜杠/空白等危险输入', () => {
  const valid = [
    'lodash',
    'lodash.merge',
    'a',
    '0',
    'my-plugin',
    'my_plugin',
    'my~plugin',
    '@scope/pkg',
    '@scope/my.pkg',
    '@a/b',
    'a'.repeat(214),
    '@a/' + 'b'.repeat(211),
  ];
  for (const name of valid) assert.equal(isValidPackageName(name), true, name);
  assert.equal(('@a/' + 'b'.repeat(211)).length, 214);

  const invalid = [
    '',
    ' ',
    'a b',
    '..',
    '../etc',
    'a..b',
    '@scope/../pkg',
    '@scope/pkg/extra',
    'scope/pkg',
    '@scope',
    '@/pkg',
    '@scope/',
    'pkg/',
    '/pkg',
    '.pkg',
    '_pkg',
    '-pkg',
    'pkg%2fname',
    'pkg%2Fname',
    'pkg/name',
    'UPPER',
    'Pkg',
    'pkg?x',
    'pkg#x',
    'pkg\\name',
    'pkg\nname',
    'a'.repeat(215),
    '@scope/' + 'b'.repeat(208),
    null,
    undefined,
    123,
    {},
    ['pkg'],
  ];
  for (const name of invalid) assert.equal(isValidPackageName(name), false, String(name));
});

test('isValidVersion 严格校验 semver（不允许 v 前缀、前导零、超长）', () => {
  const valid = [
    '0.0.0',
    '1.2.3',
    '10.20.30',
    '1.2.3-alpha',
    '1.2.3-alpha.1',
    '1.2.3-0.3.7',
    '1.2.3-x.7.z.92',
    '1.2.3-rc.1+build.5',
    '1.2.3+build.1',
    '1.0.0-alpha+001',
    '1.0.0+20130313144700',
    '1.0.0-beta+exp.sha.5114f85',
    '1.0.0+21AF26D3----117B344092BD',
    '1.2.3-0a',
  ];
  for (const version of valid) assert.equal(isValidVersion(version), true, version);

  const invalid = [
    '',
    'v1.2.3',
    'V1.2.3',
    '1.2',
    '1',
    '1.2.3.4',
    '01.2.3',
    '1.02.3',
    '1.2.03',
    '1.2.3-',
    '1.2.3+',
    '1.2.3-01',
    '1.2.3-alpha..1',
    '1.2.3+_',
    '1.2.3-alpha_1',
    ' 1.2.3',
    '1.2.3 ',
    '1.2.3\n',
    'a.b.c',
    '1.2.3-ä',
    '1'.repeat(129) + '.0.0',
    '1.0.0-' + 'a'.repeat(123),
    null,
    undefined,
    123,
  ];
  for (const version of invalid) assert.equal(isValidVersion(version), false, String(version));
  // 128 字符的场景：'1.0.0-' + 122 个 a 恰好 128，合法。
  assert.equal(('1.0.0-' + 'a'.repeat(122)).length, 128);
  assert.equal(isValidVersion('1.0.0-' + 'a'.repeat(122)), true);
  assert.equal(isValidVersion('1.0.0-' + 'a'.repeat(123)), false);
});

// ---------------------------------------------------------------------------
// 二、GitHub 仓库解析
// ---------------------------------------------------------------------------

test('parseGitHubRepository 支持各种 GitHub URL/简写/对象形式并规范化输出', () => {
  const expected = {
    host: 'github.com',
    owner: 'owner',
    repo: 'repo',
    url: 'https://github.com/owner/repo',
  };
  const forms = [
    'github:owner/repo',
    'GITHUB:owner/repo',
    'github:owner/repo#main',
    'owner/repo',
    'owner/repo.git',
    'git+https://github.com/owner/repo.git',
    'https://github.com/owner/repo',
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo/',
    'https://github.com/owner/repo/tree/main/packages/x?tab=readme#top',
    'http://github.com/owner/repo',
    'git://github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'git@github.com:owner/repo',
    'ssh://git@github.com/owner/repo.git',
    'ssh://git@github.com:22/owner/repo.git',
    'git+ssh://git@github.com/owner/repo.git',
    'git+https://user:pass@github.com/owner/repo.git',
    'https://user:pass@GITHUB.COM/owner/repo.git',
    'https://www.github.com/owner/repo',
    'HTTPS://WWW.GITHUB.COM/owner/repo.GIT',
    'github.com/owner/repo',
    'www.github.com/owner/repo.git',
    { type: 'git', url: 'git+https://github.com/owner/repo.git' },
    { url: 'https://github.com/owner/repo' },
    { type: 'git', url: 'github:owner/repo' },
  ];
  for (const input of forms) {
    assert.deepEqual(parseGitHubRepository(input), expected, JSON.stringify(input));
  }
  // 仓库名允许以点开头（例如 GitHub 的 .github 仓库），仅拒绝 "." 与 ".."。
  assert.deepEqual(parseGitHubRepository('https://github.com/owner/.github'), {
    host: 'github.com',
    owner: 'owner',
    repo: '.github',
    url: 'https://github.com/owner/.github',
  });
  // 每次返回新对象，避免调用方修改常量。
  const first = parseGitHubRepository('owner/repo');
  const second = parseGitHubRepository('owner/repo');
  assert.notEqual(first, second);
});

test('parseGitHubRepository 拒绝非 GitHub、javascript:、路径穿越与主机混淆', () => {
  const invalid = [
    '',
    '   ',
    null,
    undefined,
    42,
    [],
    {},
    { type: 'git' },
    { url: 123 },
    { url: '' },
    'javascript:alert(1)',
    'javascript:github.com/owner/repo',
    'javascript://github.com/owner/repo',
    'data:text/plain,owner/repo',
    'data://github.com/owner/repo',
    'file:///github.com/owner/repo',
    'ftp://github.com/owner/repo',
    'https://gitlab.com/owner/repo',
    'https://bitbucket.org/owner/repo',
    'git@gitlab.com:owner/repo.git',
    'git://gitlab.com/owner/repo.git',
    'https://github.com.evil.example/owner/repo',
    'https://evil.example/github.com/owner/repo',
    'https://github.com@evil.example/owner/repo',
    'https://github.com./owner/repo',
    'https://github.com:bad/owner/repo',
    'https://github.com/owner',
    'https://github.com/',
    'https://github.com/owner/',
    'https://github.com/owner/repo%2f..%2fetc',
    'https://github.com/owner/..',
    'https://github.com/owner/%2e%2e',
    'https://github.com/../etc/passwd',
    'https://github.com/owner/../../etc/passwd',
    'https://github.com/owner/repo/..',
    'https://github.com/./owner/repo',
    'https://github.com\\evil.example/owner/repo',
    'https://evil.example\\@github.com/owner/repo',
    'owner/..',
    'owner/%2e%2e',
    '../repo',
    'owner/repo with space',
    'https://github.com/owner/repo\n',
    'https://github.com/owner/repo name',
    'https://github.com/ow ner/repo',
    'https://github.com/owner/.git',
    'https://github.com/owner/a..b',
    'https://github.com/own_er/repo',
    'https://github.com/-owner/repo',
    'https://github.com/owner-/repo',
    'github:owner',
    'github:',
    'git@github.com:owner',
    'git@github.com:owner/repo/../../x',
    'git+https://gitlab.com/owner/repo.git',
  ];
  for (const input of invalid) {
    assert.equal(parseGitHubRepository(input), null, JSON.stringify(input));
  }
});

// ---------------------------------------------------------------------------
// 三、tag 与版本精确匹配
// ---------------------------------------------------------------------------

test('tagMatchesVersion 覆盖常见 tag 形式并精确匹配版本', () => {
  const trueCases = [
    ['v1.2.3', '1.2.3'],
    ['V1.2.3', '1.2.3'],
    ['1.2.3', '1.2.3'],
    ['v1.2.3', '1.2.3', 'pkg'],
    ['pkg@1.2.3', '1.2.3', 'pkg'],
    ['pkg@v1.2.3', '1.2.3', 'pkg'],
    ['@scope/pkg@1.2.3', '1.2.3', '@scope/pkg'],
    ['pkg-v1.2.3', '1.2.3', 'pkg'],
    ['pkg-1.2.3', '1.2.3', 'pkg'],
    ['@scope/pkg-v1.2.3', '1.2.3', '@scope/pkg'],
    ['@scope/pkg-1.2.3', '1.2.3', '@scope/pkg'],
    ['packages/pkg/v1.2.3', '1.2.3', 'pkg'],
    ['packages/pkg/1.2.3', '1.2.3', 'pkg'],
    ['packages/pkg/1.2.3', '1.2.3', '@scope/pkg'],
    ['packages/pkg-v1.2.3', '1.2.3', 'pkg'],
    ['packages/pkg@1.2.3', '1.2.3', 'pkg'],
    ['@scope/pkg/v1.2.3', '1.2.3', '@scope/pkg'],
    ['v1.2.3-beta.1', '1.2.3-beta.1', 'pkg'],
    ['pkg@1.2.3-rc.1', '1.2.3-rc.1', 'pkg'],
    ['v1.2.3+build.5', '1.2.3+build.5', 'pkg'],
    ['pkg@1.2.3', '1.2.3'],
    ['@scope/pkg@1.2.3', '1.2.3'],
    ['packages/pkg/v1.2.3', '1.2.3'],
    ['pkg-v1.2.3', '1.2.3'],
    ['release/v1.2.3', '1.2.3'],
  ];
  for (const [tag, version, name] of trueCases) {
    assert.equal(tagMatchesVersion(tag, version, name), true, `${tag} / ${version} / ${name}`);
  }

  const falseCases = [
    ['v1.2.30', '1.2.3'],
    ['1.2.30', '1.2.3'],
    ['1.2.3', '1.2.30'],
    ['v1.2', '1.2.3'],
    ['1.2', '1.2.3'],
    ['v1.2.3-rc.1', '1.2.3'],
    ['v1.2.3', '1.2.3-rc.1'],
    ['v1.2.3+build.1', '1.2.3'],
    ['v1.2.3', 'v1.2.3', 'pkg'],
    ['pkg@1.2.30', '1.2.3', 'pkg'],
    ['other@1.2.3', '1.2.3', 'pkg'],
    ['pkg@1.2.3', '1.2.3', 'other'],
    ['@scope/pkg@1.2.3', '1.2.3', 'pkg'],
    ['@scope/pkg@1.2.3', '1.2.3', '@other/pkg'],
    ['@scope/pkg-1.2.3', '1.2.3', 'pkg'],
    ['pkg-v1.2.30', '1.2.3', 'pkg'],
    ['other-v1.2.3', '1.2.3', 'pkg'],
    ['packages/other/v1.2.3', '1.2.3', 'pkg'],
    ['packages/pkg/v1.2.30', '1.2.3', 'pkg'],
    ['release/v1.2.3', '1.2.3', 'pkg'],
    ['v1.2.3', '1.2'],
    ['', '1.2.3'],
    ['v1.2.3 ', '1.2.3'],
    ['v1.2.3\n', '1.2.3'],
    ['pkg@1.2.3', '1.2.3', 'invalid pkg'],
    ['v1.2.3'],
    [null, '1.2.3'],
    ['v1.2.3', null],
  ];
  for (const [tag, version, name] of falseCases) {
    assert.equal(tagMatchesVersion(tag, version, name), false, `${tag} / ${version} / ${name}`);
  }
});

// ---------------------------------------------------------------------------
// 四、更新说明服务 lookup
// ---------------------------------------------------------------------------

test('lookup 成功：请求 npm 精确版本与 GitHub Releases，并返回规范化成功对象', async () => {
  const fetchImpl = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    { match: GITHUB_URL, respond: jsonResponse([RELEASE_MATCH]) },
  ]);
  const service = createReleaseNotesService({ fetchImpl, env: {} });
  const notes = await service.lookup('demo', '1.2.3');

  assert.deepEqual(notes, {
    ok: true,
    name: 'demo',
    version: '1.2.3',
    source: 'github-release',
    reason: null,
    detail: null,
    repository: REPO_OBJECT,
    release: {
      tagName: 'v1.2.3',
      name: '1.2.3',
      url: 'https://github.com/acme/demo/releases/tag/v1.2.3',
      publishedAt: '2025-02-01T00:00:00Z',
      body: '## 更新\n- 修复问题',
      truncated: false,
      prerelease: false,
    },
    links: {
      npm: 'https://www.npmjs.com/package/demo/v/1.2.3',
      repository: 'https://github.com/acme/demo',
      releases: 'https://github.com/acme/demo/releases',
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(notes)), notes);

  assert.equal(fetchImpl.calls.length, 2);
  const [npmCall, githubCall] = fetchImpl.calls;
  assert.equal(npmCall.url, 'https://registry.npmjs.org/demo/1.2.3');
  assert.equal(npmCall.init.method, 'GET');
  assert.ok(npmCall.init.signal instanceof AbortSignal);
  assert.equal(npmCall.headers.get('accept'), 'application/json');
  assert.equal(npmCall.headers.get('user-agent'), NAME);
  assert.equal(npmCall.headers.has('authorization'), false);

  assert.equal(githubCall.url, 'https://api.github.com/repos/acme/demo/releases?per_page=100');
  assert.equal(githubCall.init.method, 'GET');
  assert.ok(githubCall.init.signal instanceof AbortSignal);
  assert.equal(githubCall.headers.get('accept'), 'application/vnd.github+json');
  assert.equal(githubCall.headers.get('x-github-api-version'), '2022-11-28');
  assert.equal(githubCall.headers.get('user-agent'), NAME);
  assert.equal(githubCall.headers.has('authorization'), false);
});

test('lookup scoped 包：registry URL 把 / 编码为 %2f，npm 链接保留 @scope/name', async () => {
  const scopedFetch = routeFetch([
    {
      match: 'https://registry.npmjs.org/@scope%2fpkg/2.0.0',
      respond: jsonResponse({
        name: '@scope/pkg',
        version: '2.0.0',
        repository: { type: 'git', url: 'git+https://github.com/scope-org/pkg.git' },
      }),
    },
    {
      match: 'https://api.github.com/repos/scope-org/pkg/releases?per_page=100',
      respond: jsonResponse([
        {
          tag_name: '@scope/pkg@2.0.0',
          name: 'pkg 2.0.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/scope-org/pkg/releases/tag/%40scope%2Fpkg%402.0.0',
          published_at: '2025-03-01T00:00:00Z',
          body: 'scoped notes',
        },
      ]),
    },
  ]);
  const service = createReleaseNotesService({ fetchImpl: scopedFetch, env: {} });
  const notes = await service.lookup('@scope/pkg', '2.0.0');

  assert.equal(notes.ok, true);
  assert.equal(notes.source, 'github-release');
  assert.equal(scopedFetch.calls[0].url, 'https://registry.npmjs.org/@scope%2fpkg/2.0.0');
  assert.deepEqual(notes.repository, {
    host: 'github.com',
    owner: 'scope-org',
    repo: 'pkg',
    url: 'https://github.com/scope-org/pkg',
  });
  assert.equal(notes.release.tagName, '@scope/pkg@2.0.0');
  assert.equal(notes.release.name, 'pkg 2.0.0');
  assert.equal(notes.links.npm, 'https://www.npmjs.com/package/@scope/pkg/v/2.0.0');
  assert.equal(notes.links.repository, 'https://github.com/scope-org/pkg');
  assert.equal(notes.links.releases, 'https://github.com/scope-org/pkg/releases');
});

test('GitHub Releases 过滤 draft，并在非 draft 中取第一条匹配 tag（1.2.30 不误配 1.2.3）', async () => {
  const releases = [
    { tag_name: 'v1.2.3', name: '草稿', draft: true, prerelease: false, body: 'draft' },
    { tag_name: 'v1.2.2', name: '旧版本', draft: false, prerelease: false, body: 'old' },
    { tag_name: 'v1.2.30', name: '后缀不同的版本', draft: false, prerelease: false, body: 'wrong' },
    {
      tag_name: 'v1.2.3',
      name: '第一条正式命中',
      draft: false,
      prerelease: true,
      html_url: 'https://github.com/acme/demo/releases/tag/v1.2.3',
      published_at: '2025-02-01T00:00:00Z',
      body: 'first',
    },
    {
      tag_name: '1.2.3',
      name: '第二条命中',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/acme/demo/releases/tag/1.2.3',
      body: 'second',
    },
    null,
    { draft: false },
  ];
  const { service, fetchImpl } = serviceWith([
    { match: NPM_URL, respond: manifestResponse() },
    { match: GITHUB_URL, respond: jsonResponse(releases) },
  ]);
  const notes = await service.lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.release.tagName, 'v1.2.3');
  assert.equal(notes.release.name, '第一条正式命中');
  assert.equal(notes.release.body, 'first');
  assert.equal(notes.release.prerelease, true);
  assert.equal(notes.release.url, 'https://github.com/acme/demo/releases/tag/v1.2.3');
  assert.equal(fetchImpl.calls.length, 2);
});

test('release body 超过 maxBodyChars 时截断并标记 truncated，字段缺失时正确回落', async () => {
  const longBody = '0123456789ABCDEFGHIJ';
  const { service } = serviceWith(
    [
      { match: NPM_URL, respond: manifestResponse() },
      {
        match: GITHUB_URL,
        respond: jsonResponse([
          {
            tag_name: 'v1.2.3',
            name: null,
            draft: false,
            html_url: 'https://evil.example/releases/v1.2.3',
            published_at: null,
            body: longBody,
            prerelease: true,
          },
        ]),
      },
    ],
    { maxBodyChars: 10 },
  );
  const notes = await service.lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.release.body, '0123456789');
  assert.equal(notes.release.truncated, true);
  assert.equal(notes.release.name, 'v1.2.3');
  // 非 github.com 的 html_url 不采用，回落为构造的 GitHub 链接。
  assert.equal(notes.release.url, 'https://github.com/acme/demo/releases/tag/v1.2.3');
  assert.equal(notes.release.publishedAt, null);
  assert.equal(notes.release.prerelease, true);
});

test('body 长度等于 maxBodyChars 不截断；缺失 body 归一为空字符串；www.github.com 链接规范化', async () => {
  const releases = [
    {
      tag_name: 'v1.2.3',
      name: '恰好',
      draft: false,
      prerelease: false,
      html_url: 'https://www.github.com/acme/demo/releases/tag/v1.2.3',
      published_at: '2025-01-01T00:00:00Z',
      body: '0123456789',
    },
    {
      tag_name: 'v1.2.4',
      name: '缺失 body',
      draft: false,
      prerelease: false,
      published_at: null,
      body: null,
    },
  ];
  const { service } = serviceWith(
    [
      {
        match: /^https:\/\/registry\.npmjs\.org\/demo\/1\.2\.\d+$/,
        respond: (record) => {
          const version = record.url.split('/').pop();
          return jsonResponse({ name: 'demo', version, repository: REPO_FIELD });
        },
      },
      { match: GITHUB_URL, respond: () => jsonResponse(releases) },
    ],
    { maxBodyChars: 10 },
  );
  const exact = await service.lookup('demo', '1.2.3');
  assert.equal(exact.ok, true);
  assert.equal(exact.release.body, '0123456789');
  assert.equal(exact.release.truncated, false);
  assert.equal(exact.release.url, 'https://github.com/acme/demo/releases/tag/v1.2.3');

  const empty = await service.lookup('demo', '1.2.4');
  assert.equal(empty.ok, true);
  assert.equal(empty.release.body, '');
  assert.equal(empty.release.truncated, false);
  assert.equal(empty.release.url, 'https://github.com/acme/demo/releases/tag/v1.2.4');
  assert.equal(empty.release.publishedAt, null);
});

test('各种失败都映射为 HTTP 200 语义的 fallback（ok:true、source:fallback、正确 reason/detail 与仓库保留规则）', async () => {
  const scenarios = [
    {
      title: 'manifest 缺少 repository',
      registry: manifestResponse({ repository: undefined }),
      reason: 'no-repository',
      detail: null,
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'manifest repository 为 null',
      registry: manifestResponse({ repository: null }),
      reason: 'no-repository',
      detail: null,
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'repository 非 GitHub（GitLab）',
      registry: manifestResponse({ repository: 'https://gitlab.com/acme/demo.git' }),
      reason: 'not-github',
      detail: null,
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'repository 为 javascript: 协议',
      registry: manifestResponse({ repository: 'javascript:alert(1)' }),
      reason: 'not-github',
      detail: null,
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'repository 对象缺少 url',
      registry: manifestResponse({ repository: { type: 'git' } }),
      reason: 'not-github',
      detail: null,
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 返回 404',
      registry: jsonResponse({ error: 'Not found' }, { status: 404 }),
      reason: 'registry-error',
      detail: 'HTTP 404',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 返回 500',
      registry: jsonResponse({ error: 'boom' }, { status: 500 }),
      reason: 'registry-error',
      detail: 'HTTP 500',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 返回无效 JSON',
      registry: new Response('{broken', { status: 200 }),
      reason: 'registry-error',
      detail: 'invalid-json',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 返回非对象 JSON',
      registry: jsonResponse(['not', 'manifest']),
      reason: 'registry-error',
      detail: 'invalid-json',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 网络错误',
      registry: () => {
        throw new TypeError('fetch failed');
      },
      reason: 'registry-error',
      detail: 'network-error',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 超时（TimeoutError）',
      registry: () => {
        throw namedError('TimeoutError');
      },
      reason: 'timeout',
      detail: 'timeout',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'registry 超时（AbortError）',
      registry: () => {
        throw namedError('AbortError');
      },
      reason: 'timeout',
      detail: 'timeout',
      repository: null,
      githubCalls: 0,
    },
    {
      title: 'GitHub 返回 401',
      github: jsonResponse({ message: 'Bad credentials' }, { status: 401 }),
      reason: 'github-unauthorized',
      detail: 'HTTP 401',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回 403 且 x-ratelimit-remaining 为 0',
      github: jsonResponse(
        { message: 'Forbidden' },
        { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
      ),
      reason: 'rate-limited',
      detail: 'HTTP 403',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回 403 且 message 含 rate limit',
      github: jsonResponse(
        { message: 'You have exceeded a secondary rate limit. Please wait.' },
        { status: 403 },
      ),
      reason: 'rate-limited',
      detail: 'HTTP 403',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回 403 且非限流',
      github: jsonResponse({ message: 'Resource not accessible by integration' }, { status: 403 }),
      reason: 'github-error',
      detail: 'HTTP 403',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回 429',
      github: jsonResponse({ message: 'Too many requests' }, { status: 429 }),
      reason: 'rate-limited',
      detail: 'HTTP 429',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回 404',
      github: jsonResponse({ message: 'Not Found' }, { status: 404 }),
      reason: 'github-error',
      detail: 'HTTP 404',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回 500',
      github: jsonResponse({ message: 'Server Error' }, { status: 500 }),
      reason: 'github-error',
      detail: 'HTTP 500',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 网络错误',
      github: () => {
        throw new TypeError('fetch failed');
      },
      reason: 'github-error',
      detail: 'network-error',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 超时（TimeoutError）',
      github: () => {
        throw namedError('TimeoutError');
      },
      reason: 'timeout',
      detail: 'timeout',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 超时（AbortError）',
      github: () => {
        throw namedError('AbortError');
      },
      reason: 'timeout',
      detail: 'timeout',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回无效 JSON',
      github: new Response('not-json', { status: 200 }),
      reason: 'github-error',
      detail: 'invalid-json',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub 返回非数组 JSON',
      github: jsonResponse({ message: 'not a list' }),
      reason: 'github-error',
      detail: 'invalid-response',
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub Releases 列表为空',
      github: jsonResponse([]),
      reason: 'no-release',
      detail: null,
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub Releases 无匹配 tag',
      github: jsonResponse([
        { tag_name: 'v9.9.9', draft: false },
        { tag_name: 'v1.2.30', draft: false },
      ]),
      reason: 'no-release',
      detail: null,
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
    {
      title: 'GitHub Releases 只有匹配的 draft',
      github: jsonResponse([{ tag_name: 'v1.2.3', draft: true }]),
      reason: 'no-release',
      detail: null,
      repository: REPO_OBJECT,
      githubCalls: 1,
    },
  ];

  for (const scenario of scenarios) {
    const fetchImpl = routeFetch([
      { match: NPM_URL, respond: scenario.registry ?? manifestResponse() },
      { match: GITHUB_URL, respond: scenario.github ?? jsonResponse([RELEASE_MATCH]) },
    ]);
    const service = createReleaseNotesService({ fetchImpl, env: {} });
    const notes = await service.lookup('demo', '1.2.3');

    assert.equal(notes.ok, true, scenario.title);
    assert.equal(notes.source, 'fallback', scenario.title);
    assert.equal(notes.reason, scenario.reason, scenario.title);
    assert.equal(notes.detail, scenario.detail, scenario.title);
    assert.equal(notes.name, 'demo', scenario.title);
    assert.equal(notes.version, '1.2.3', scenario.title);
    assert.equal(notes.release, null, scenario.title);
    assert.equal(notes.links.npm, 'https://www.npmjs.com/package/demo/v/1.2.3', scenario.title);
    if (scenario.repository) {
      assert.deepEqual(notes.repository, scenario.repository, scenario.title);
      assert.equal(notes.links.repository, scenario.repository.url, scenario.title);
      assert.equal(notes.links.releases, `${scenario.repository.url}/releases`, scenario.title);
    } else {
      assert.equal(notes.repository, null, scenario.title);
      assert.equal(notes.links.repository, null, scenario.title);
      assert.equal(notes.links.releases, null, scenario.title);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(notes)), notes, scenario.title);

    const githubCalls = fetchImpl.calls.filter((call) =>
      call.url.startsWith('https://api.github.com/'),
    );
    assert.equal(githubCalls.length, scenario.githubCalls, scenario.title);
  }
});

test('响应体读取阶段的超时也归类 timeout；403 的非 JSON 文本含 rate limit 仍识别为 rate-limited', async () => {
  // registry 响应体读取超时：尚无已解析仓库，链接字段降级为 null。
  const registryBodyTimeout = routeFetch([
    {
      match: NPM_URL,
      respond: {
        ok: true,
        status: 200,
        text: async () => {
          throw namedError('TimeoutError');
        },
      },
    },
  ]);
  let notes = await createReleaseNotesService({
    fetchImpl: registryBodyTimeout,
    env: {},
  }).lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.source, 'fallback');
  assert.equal(notes.reason, 'timeout');
  assert.equal(notes.detail, 'timeout');
  assert.equal(notes.repository, null);
  assert.equal(notes.release, null);
  assert.equal(notes.links.repository, null);

  // GitHub 响应体读取超时（AbortError）：保留已解析仓库。
  const githubBodyTimeout = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    {
      match: GITHUB_URL,
      respond: {
        ok: true,
        status: 200,
        text: async () => {
          throw namedError('AbortError');
        },
      },
    },
  ]);
  notes = await createReleaseNotesService({
    fetchImpl: githubBodyTimeout,
    env: {},
  }).lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.source, 'fallback');
  assert.equal(notes.reason, 'timeout');
  assert.deepEqual(notes.repository, REPO_OBJECT);
  assert.equal(notes.links.repository, REPO_OBJECT.url);

  // 403 但响应体是非 JSON 文本，仍通过文本中的 rate limit 识别为限流。
  const plainTextRateLimit = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    {
      match: GITHUB_URL,
      respond: new Response('API rate limit exceeded for 127.0.0.1', {
        status: 403,
        headers: { 'content-type': 'text/plain' },
      }),
    },
  ]);
  notes = await createReleaseNotesService({
    fetchImpl: plainTextRateLimit,
    env: {},
  }).lookup('demo', '1.2.3');
  assert.equal(notes.reason, 'rate-limited');
  assert.equal(notes.detail, 'HTTP 403');
  assert.deepEqual(notes.repository, REPO_OBJECT);

  // 403 且剩余配额不为 0，继续读取 body 判断限流时若 body 超时，也归类为 timeout。
  const forbiddenBodyTimeout = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    {
      match: GITHUB_URL,
      respond: {
        ok: false,
        status: 403,
        headers: new Headers({ 'x-ratelimit-remaining': '50' }),
        text: async () => {
          throw namedError('TimeoutError');
        },
      },
    },
  ]);
  notes = await createReleaseNotesService({
    fetchImpl: forbiddenBodyTimeout,
    env: {},
  }).lookup('demo', '1.2.3');
  assert.equal(notes.reason, 'timeout');
  assert.equal(notes.detail, 'timeout');
  assert.deepEqual(notes.repository, REPO_OBJECT);

  // 只有 json() 的简化响应对象同样兼容。
  const jsonOnly = routeFetch([
    {
      match: NPM_URL,
      respond: {
        ok: true,
        status: 200,
        json: async () => ({ name: 'demo', version: '1.2.3', repository: REPO_FIELD }),
      },
    },
    {
      match: GITHUB_URL,
      respond: { ok: true, status: 200, json: async () => [RELEASE_MATCH] },
    },
  ]);
  notes = await createReleaseNotesService({ fetchImpl: jsonOnly, env: {} }).lookup(
    'demo',
    '1.2.3',
  );
  assert.equal(notes.source, 'github-release');
  assert.equal(notes.release.body, RELEASE_MATCH.body);
});

test('lookup 非法 name/version 抛 TypeError，且不发起任何请求', async () => {
  const fetchImpl = routeFetch([]);
  const service = createReleaseNotesService({ fetchImpl, env: {} });
  const invalidCalls = [
    ['bad name', '1.2.3'],
    ['..', '1.2.3'],
    ['demo/other', '1.2.3'],
    ['demo', 'v1.2.3'],
    ['demo', '1.2'],
    ['demo', '01.2.3'],
    [null, '1.2.3'],
    ['demo', undefined],
    [123, 456],
  ];
  for (const [name, version] of invalidCalls) {
    await assert.rejects(() => service.lookup(name, version), TypeError);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

// ---------------------------------------------------------------------------
// 五、token、缓存与并发
// ---------------------------------------------------------------------------

test('GitHub token 优先级正确、仅发往 GitHub 且绝不出现在成功/失败结果中', async () => {
  const priorityCases = [
    [
      {
        DSH_BETTER_PLUGIN_MANAGEMENT_GITHUB_TOKEN: 'token-1',
        DSH_GITHUB_TOKEN: 'token-2',
        GITHUB_TOKEN: 'token-3',
        GH_TOKEN: 'token-4',
      },
      'token-1',
    ],
    [
      { DSH_BETTER_PLUGIN_MANAGEMENT_GITHUB_TOKEN: '', DSH_GITHUB_TOKEN: 'token-2', GITHUB_TOKEN: 'token-3', GH_TOKEN: 'token-4' },
      'token-2',
    ],
    [{ DSH_GITHUB_TOKEN: '', GITHUB_TOKEN: 'token-3', GH_TOKEN: 'token-4' }, 'token-3'],
    [{ GITHUB_TOKEN: '', GH_TOKEN: 'token-4' }, 'token-4'],
    [{ GH_TOKEN: '' }, null],
    [{}, null],
  ];

  for (const [env, expectedToken] of priorityCases) {
    const fetchImpl = routeFetch([
      { match: NPM_URL, respond: manifestResponse() },
      { match: GITHUB_URL, respond: jsonResponse([RELEASE_MATCH]) },
    ]);
    const service = createReleaseNotesService({ fetchImpl, env });
    const notes = await service.lookup('demo', '1.2.3');
    assert.equal(notes.ok, true);
    const [npmCall, githubCall] = fetchImpl.calls;
    // registry 请求永远不携带 token。
    assert.equal(npmCall.headers.has('authorization'), false);
    if (expectedToken === null) {
      assert.equal(githubCall.headers.has('authorization'), false);
    } else {
      assert.equal(githubCall.headers.get('authorization'), `Bearer ${expectedToken}`);
    }
    assert.equal(JSON.stringify(notes).includes('token-'), false);
  }

  const secret = 'ghp_SUPER_SECRET_TOKEN_VALUE';
  const errorCases = [
    { status: 401, message: 'Bad credentials', reason: 'github-unauthorized', headers: {} },
    { status: 500, message: 'Server Error', reason: 'github-error', headers: {} },
    {
      status: 403,
      message: 'API rate limit exceeded',
      reason: 'rate-limited',
      headers: { 'x-ratelimit-remaining': '0' },
    },
  ];
  for (const scenario of errorCases) {
    const fetchImpl = routeFetch([
      { match: NPM_URL, respond: manifestResponse() },
      {
        match: GITHUB_URL,
        respond: jsonResponse(
          { message: scenario.message },
          { status: scenario.status, headers: scenario.headers },
        ),
      },
    ]);
    const service = createReleaseNotesService({ fetchImpl, env: { GITHUB_TOKEN: secret } });
    const notes = await service.lookup('demo', '1.2.3');
    assert.equal(notes.ok, true);
    assert.equal(notes.reason, scenario.reason);
    assert.equal(notes.detail, `HTTP ${scenario.status}`);
    assert.equal(JSON.stringify(notes).includes(secret), false);
    assert.equal(notes.detail.includes(secret), false);
  }

  // fetch 抛出的异常信息里即使带 token 也不能透出。
  const throwingFetch = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    {
      match: GITHUB_URL,
      respond: () => {
        throw new Error(`request failed with ${secret}`);
      },
    },
  ]);
  const throwingService = createReleaseNotesService({
    fetchImpl: throwingFetch,
    env: { GITHUB_TOKEN: secret },
  });
  const thrownNotes = await throwingService.lookup('demo', '1.2.3');
  assert.equal(thrownNotes.ok, true);
  assert.equal(thrownNotes.reason, 'github-error');
  assert.equal(thrownNotes.detail, 'network-error');
  assert.equal(JSON.stringify(thrownNotes).includes(secret), false);

  // registry 失败路径同样不携带 token、不泄漏。
  const registryFetch = routeFetch([
    {
      match: NPM_URL,
      respond: () => {
        throw new Error(`registry failed with ${secret}`);
      },
    },
  ]);
  const registryService = createReleaseNotesService({
    fetchImpl: registryFetch,
    env: { GITHUB_TOKEN: secret },
  });
  const registryNotes = await registryService.lookup('demo', '1.2.3');
  assert.equal(registryNotes.reason, 'registry-error');
  assert.equal(registryFetch.calls[0].headers.has('authorization'), false);
  assert.equal(JSON.stringify(registryNotes).includes(secret), false);
});

test('lookup 缓存命中、TTL 边界过期、返回克隆对象（外部修改不污染缓存）', async () => {
  let clock = 1000;
  const fetchImpl = routeFetch([
    { match: NPM_URL, respond: () => manifestResponse() },
    { match: GITHUB_URL, respond: () => jsonResponse([RELEASE_MATCH]) },
  ]);
  const service = createReleaseNotesService({
    fetchImpl,
    env: {},
    now: () => clock,
    ttlMs: 600000,
    failureTtlMs: 30000,
  });

  const first = await service.lookup('demo', '1.2.3');
  const second = await service.lookup('demo', '1.2.3');
  assert.deepEqual(second, first);
  assert.notEqual(second, first);
  assert.notEqual(second.release, first.release);
  assert.notEqual(second.links, first.links);
  assert.equal(fetchImpl.calls.length, 2);

  clock += 599999;
  await service.lookup('demo', '1.2.3');
  assert.equal(fetchImpl.calls.length, 2);

  // 达到 ttlMs 边界即过期，重新请求 registry + GitHub。
  clock += 1;
  await service.lookup('demo', '1.2.3');
  assert.equal(fetchImpl.calls.length, 4);

  // 修改返回值不应影响缓存。
  const mutated = await service.lookup('demo', '1.2.3');
  mutated.release.body = 'tampered';
  mutated.links.npm = 'https://evil.example/';
  const again = await service.lookup('demo', '1.2.3');
  assert.equal(again.release.body, '## 更新\n- 修复问题');
  assert.equal(again.links.npm, 'https://www.npmjs.com/package/demo/v/1.2.3');
  assert.equal(fetchImpl.calls.length, 4);
});

test('fallback 使用较短的 failureTtlMs 缓存，clearCache 后强制重新请求', async () => {
  let clock = 5000;
  const fetchImpl = routeFetch([
    { match: NPM_URL, respond: () => jsonResponse({ error: 'boom' }, { status: 500 }) },
  ]);
  const service = createReleaseNotesService({
    fetchImpl,
    env: {},
    now: () => clock,
    ttlMs: 600000,
    failureTtlMs: 30000,
  });

  const first = await service.lookup('demo', '1.2.3');
  assert.equal(first.ok, true);
  assert.equal(first.reason, 'registry-error');
  assert.equal(fetchImpl.calls.length, 1);

  clock += 29999;
  const second = await service.lookup('demo', '1.2.3');
  assert.deepEqual(second, first);
  assert.equal(fetchImpl.calls.length, 1);

  clock += 1;
  await service.lookup('demo', '1.2.3');
  assert.equal(fetchImpl.calls.length, 2);

  service.clearCache();
  await service.lookup('demo', '1.2.3');
  assert.equal(fetchImpl.calls.length, 3);
});

test('同一缓存键的并发 lookup 合并为一次 in-flight 请求，结束后命中缓存', async () => {
  let releaseRegistry;
  const registryGate = new Promise((resolve) => {
    releaseRegistry = resolve;
  });
  let releaseGithub;
  const githubGate = new Promise((resolve) => {
    releaseGithub = resolve;
  });

  const fetchImpl = routeFetch([
    {
      match: NPM_URL,
      respond: async () => {
        await registryGate;
        return manifestResponse();
      },
    },
    {
      match: GITHUB_URL,
      respond: async () => {
        await githubGate;
        return jsonResponse([RELEASE_MATCH]);
      },
    },
  ]);
  const service = createReleaseNotesService({ fetchImpl, env: {} });

  const p1 = service.lookup('demo', '1.2.3');
  const p2 = service.lookup('demo', '1.2.3');
  const p3 = service.lookup('demo', '1.2.3');
  // 尚未释放 registry 响应，三个调用只应产生一次 registry 请求。
  assert.equal(fetchImpl.calls.length, 1);

  releaseRegistry();
  // 等待 microtask 推进到 GitHub 请求发出（仍在等待 githubGate）。
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchImpl.calls.length, 2);

  // GitHub 请求进行中再次并发调用，仍应复用同一个 in-flight 任务。
  const p4 = service.lookup('demo', '1.2.3');
  releaseGithub();

  const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
  for (const result of [r1, r2, r3, r4]) {
    assert.equal(result.ok, true);
    assert.equal(result.release.tagName, 'v1.2.3');
    assert.deepEqual(result, r1);
  }
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[0].url, NPM_URL);
  assert.equal(fetchImpl.calls[1].url, GITHUB_URL);

  // 完成后命中缓存，不再请求。
  await service.lookup('demo', '1.2.3');
  assert.equal(fetchImpl.calls.length, 2);
});

test('缓存按插入顺序淘汰最旧条目，maxCacheEntries=0 时不缓存', async () => {
  const { fetchImpl, counts } = createVersionedFetch();
  const service = createReleaseNotesService({ fetchImpl, env: {}, maxCacheEntries: 2 });

  await service.lookup('demo', '1.0.0');
  await service.lookup('demo', '1.0.1');
  await service.lookup('demo', '1.0.2'); // 淘汰 1.0.0
  assert.deepEqual(Object.fromEntries(counts), { '1.0.0': 1, '1.0.1': 1, '1.0.2': 1 });

  await service.lookup('demo', '1.0.1'); // 命中
  assert.equal(counts.get('1.0.1'), 1);

  await service.lookup('demo', '1.0.0'); // 已被淘汰，重新拉取并淘汰最旧的 1.0.1
  assert.equal(counts.get('1.0.0'), 2);
  await service.lookup('demo', '1.0.1'); // 已被淘汰，重新拉取并淘汰 1.0.2
  assert.equal(counts.get('1.0.1'), 2);
  assert.equal(counts.get('1.0.2'), 1);
  await service.lookup('demo', '1.0.2'); // 已被淘汰，重新拉取
  assert.equal(counts.get('1.0.2'), 2);

  // clearCache 清空所有条目。
  service.clearCache();
  await service.lookup('demo', '1.0.2');
  assert.equal(counts.get('1.0.2'), 3);

  // 不允许缓存时每次都重新请求。
  const { fetchImpl: noCacheFetch, counts: noCacheCounts } = createVersionedFetch();
  const noCacheService = createReleaseNotesService({
    fetchImpl: noCacheFetch,
    env: {},
    maxCacheEntries: 0,
  });
  await noCacheService.lookup('demo', '1.0.0');
  await noCacheService.lookup('demo', '1.0.0');
  assert.equal(noCacheCounts.get('1.0.0'), 2);
});

// ---------------------------------------------------------------------------
// 六、分页与 Link 安全
// ---------------------------------------------------------------------------

test('依据 Link rel="next" 翻页，命中后停止；只跟随同源 releases 链接', async () => {
  const page2Url = 'https://api.github.com/repos/acme/demo/releases?per_page=100&page=2';
  const page3Url = 'https://api.github.com/repos/acme/demo/releases?per_page=100&page=3';
  const fetchImpl = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    {
      match: GITHUB_URL,
      respond: jsonResponse([{ tag_name: 'v9.0.0', draft: false }], {
        headers: {
          link: `<${page2Url}>; rel="next", <https://api.github.com/repos/acme/demo/releases?per_page=100&page=5>; rel="last"`,
        },
      }),
    },
    {
      match: page2Url,
      respond: jsonResponse(
        [
          {
            tag_name: 'v1.2.3',
            name: '第二页命中',
            draft: false,
            prerelease: false,
            body: 'ok',
            html_url: 'https://github.com/acme/demo/releases/tag/v1.2.3',
          },
        ],
        { headers: { link: `<${page3Url}>; rel="next"` } },
      ),
    },
    {
      match: page3Url,
      respond: jsonResponse([{ tag_name: 'v1.2.3', name: '不应到达', draft: false }]),
    },
  ]);
  const service = createReleaseNotesService({ fetchImpl, env: {} });
  const notes = await service.lookup('demo', '1.2.3');

  assert.equal(notes.ok, true);
  assert.equal(notes.release.name, '第二页命中');
  assert.equal(fetchImpl.calls.length, 3); // registry + 第一页 + 第二页
  assert.equal(fetchImpl.calls[1].url, GITHUB_URL);
  assert.equal(fetchImpl.calls[2].url, page2Url);
  for (const call of fetchImpl.calls) assert.ok(call.init.signal instanceof AbortSignal);
});

test('翻页达到上限（首次 + 最多再翻 3 页）后仍未命中返回 no-release，不请求第 5 页', async () => {
  let githubPageCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://registry.npmjs.org/')) return manifestResponse();
    if (String(url).startsWith('https://api.github.com/')) {
      githubPageCalls += 1;
      const parsed = new URL(String(url));
      const page = Number(parsed.searchParams.get('page') ?? '1');
      const next = page + 1;
      return jsonResponse([{ tag_name: `v0.0.${page}`, draft: false }], {
        headers: {
          link: `<https://api.github.com/repos/acme/demo/releases?per_page=100&page=${next}>; rel="next"`,
        },
      });
    }
    throw new Error(`未预期请求: ${url}`);
  };
  const service = createReleaseNotesService({ fetchImpl, env: {} });
  const notes = await service.lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.reason, 'no-release');
  assert.equal(notes.detail, null);
  assert.deepEqual(notes.repository, REPO_OBJECT);
  assert.equal(githubPageCalls, 4);
});

test('忽略指向非同源或非 releases 路径的 Link 下一页，不发起 SSRF 请求', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).startsWith('https://registry.npmjs.org/')) return manifestResponse();
    if (String(url).startsWith('https://api.github.com/')) {
      return jsonResponse([{ tag_name: 'v9.0.0', draft: false }], {
        headers: {
          link: '<https://evil.example/repos/acme/demo/releases?page=2>; rel="next", </repos/acme/demo/issues?page=2>; rel="next"',
        },
      });
    }
    throw new Error(`未预期请求: ${url}`);
  };
  const service = createReleaseNotesService({ fetchImpl, env: {} });
  const notes = await service.lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.reason, 'no-release');
  assert.equal(urls.length, 2);
  assert.equal(urls.some((url) => url.includes('evil.example')), false);
  assert.deepEqual(notes.repository, REPO_OBJECT);
});

test('翻页请求超时返回 timeout fallback 并保留已解析仓库与链接', async () => {
  const page2Url = 'https://api.github.com/repos/acme/demo/releases?per_page=100&page=2';
  const fetchImpl = routeFetch([
    { match: NPM_URL, respond: manifestResponse() },
    {
      match: GITHUB_URL,
      respond: jsonResponse([{ tag_name: 'v9.0.0', draft: false }], {
        headers: { link: `<${page2Url}>; rel="next"` },
      }),
    },
    {
      match: page2Url,
      respond: () => {
        throw namedError('TimeoutError');
      },
    },
  ]);
  const service = createReleaseNotesService({ fetchImpl, env: {} });
  const notes = await service.lookup('demo', '1.2.3');
  assert.equal(notes.ok, true);
  assert.equal(notes.source, 'fallback');
  assert.equal(notes.reason, 'timeout');
  assert.equal(notes.detail, 'timeout');
  assert.equal(notes.release, null);
  assert.deepEqual(notes.repository, REPO_OBJECT);
  assert.equal(notes.links.repository, REPO_OBJECT.url);
  assert.equal(notes.links.releases, `${REPO_OBJECT.url}/releases`);
  assert.equal(fetchImpl.calls.length, 3);
});

// ---------------------------------------------------------------------------
// 七、HTTP handler
// ---------------------------------------------------------------------------

const NOTES_FIXTURE = {
  ok: true,
  name: 'demo',
  version: '1.2.3',
  source: 'github-release',
  reason: null,
  detail: null,
  repository: REPO_OBJECT,
  release: {
    tagName: 'v1.2.3',
    name: '1.2.3',
    url: 'https://github.com/acme/demo/releases/tag/v1.2.3',
    publishedAt: '2025-02-01T00:00:00Z',
    body: 'notes',
    truncated: false,
    prerelease: false,
  },
  links: {
    npm: 'https://www.npmjs.com/package/demo/v/1.2.3',
    repository: 'https://github.com/acme/demo',
    releases: 'https://github.com/acme/demo/releases',
  },
};

function createStubService(implementation = undefined) {
  const calls = [];
  return {
    calls,
    async lookup(name, version) {
      calls.push([name, version]);
      if (implementation) return implementation(name, version);
      return { ...NOTES_FIXTURE, name, version };
    },
  };
}

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address();
  return {
    port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

function httpRequest({ port, method = 'GET', path = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const mergedHeaders = {};
    for (const [key, value] of Object.entries(headers)) mergedHeaders[key] = value;
    if (!Object.keys(headers).some((key) => key.toLowerCase() === 'host')) {
      mergedHeaders.Host = `127.0.0.1:${port}`;
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers: mergedHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // 非 JSON 响应保持 json=null，由测试断言暴露问题。
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function assertJsonHeaders(res) {
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.ok(res.json !== null && typeof res.json === 'object');
}

test('GET /health 返回 200 与 package.json 版本，带全部安全响应头；version 可注入', async () => {
  const service = createStubService();
  const { port, close } = await startServer(createHandler(service));
  try {
    const res = await httpRequest({ port, path: `${ROUTE_PREFIX}/health` });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, name: NAME, version: pkg.version });
    assertJsonHeaders(res);
    assert.equal(service.calls.length, 0);
  } finally {
    await close();
  }

  const custom = await startServer(createHandler(service, { version: '9.9.9' }));
  try {
    const res = await httpRequest({ port: custom.port, path: `${ROUTE_PREFIX}/health` });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, name: NAME, version: '9.9.9' });
    assertJsonHeaders(res);
  } finally {
    await custom.close();
  }
});

test('GET /release-notes 返回 200 与服务结果；重复参数取第一个值，scoped 包名/含 + 版本正确解码', async () => {
  const service = createStubService();
  const { port, close } = await startServer(createHandler(service));
  try {
    const res = await httpRequest({
      port,
      path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3`,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, NOTES_FIXTURE);
    assertJsonHeaders(res);
    assert.deepEqual(service.calls, [['demo', '1.2.3']]);

    const dup = await httpRequest({
      port,
      path: `${ROUTE_PREFIX}/release-notes?name=demo&name=other&version=1.2.3&version=2.0.0`,
    });
    assert.equal(dup.status, 200);
    assert.deepEqual(service.calls.at(-1), ['demo', '1.2.3']);

    const scoped = await httpRequest({
      port,
      path: `${ROUTE_PREFIX}/release-notes?name=${encodeURIComponent('@scope/pkg')}&version=${encodeURIComponent('1.2.3+build.5')}`,
    });
    assert.equal(scoped.status, 200);
    assert.deepEqual(service.calls.at(-1), ['@scope/pkg', '1.2.3+build.5']);
  } finally {
    await close();
  }

  // 降级结果由 service 决定，handler 原样以 HTTP 200 透传。
  const fallbackNotes = {
    ok: true,
    name: 'demo',
    version: '1.2.3',
    source: 'fallback',
    reason: 'no-release',
    detail: null,
    repository: REPO_OBJECT,
    release: null,
    links: {
      npm: 'https://www.npmjs.com/package/demo/v/1.2.3',
      repository: REPO_OBJECT.url,
      releases: `${REPO_OBJECT.url}/releases`,
    },
  };
  const fallbackService = createStubService(() => fallbackNotes);
  const second = await startServer(createHandler(fallbackService));
  try {
    const res = await httpRequest({
      port: second.port,
      path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3`,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, fallbackNotes);
    assertJsonHeaders(res);
  } finally {
    await second.close();
  }
});

test('release-notes 缺少或非法参数返回 400 与稳定错误码，且不调用服务', async () => {
  const service = createStubService(() => {
    throw new Error('不应调用');
  });
  const { port, close } = await startServer(createHandler(service));
  try {
    const cases = [
      { path: `${ROUTE_PREFIX}/release-notes`, code: 'invalid-request' },
      { path: `${ROUTE_PREFIX}/release-notes?name=demo`, code: 'invalid-request' },
      { path: `${ROUTE_PREFIX}/release-notes?version=1.2.3`, code: 'invalid-request' },
      { path: `${ROUTE_PREFIX}/release-notes?name=&version=1.2.3`, code: 'invalid-name' },
      { path: `${ROUTE_PREFIX}/release-notes?name=demo&version=`, code: 'invalid-version' },
      {
        path: `${ROUTE_PREFIX}/release-notes?name=${encodeURIComponent('../etc/passwd')}&version=1.2.3`,
        code: 'invalid-name',
      },
      {
        path: `${ROUTE_PREFIX}/release-notes?name=${encodeURIComponent('bad name')}&version=1.2.3`,
        code: 'invalid-name',
      },
      { path: `${ROUTE_PREFIX}/release-notes?name=demo%2fother&version=1.2.3`, code: 'invalid-name' },
      {
        path: `${ROUTE_PREFIX}/release-notes?name=${encodeURIComponent('@scope/pkg/extra')}&version=1.2.3`,
        code: 'invalid-name',
      },
      { path: `${ROUTE_PREFIX}/release-notes?name=demo&version=v1.2.3`, code: 'invalid-version' },
      { path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2`, code: 'invalid-version' },
      {
        path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3%2Bbad%20space`,
        code: 'invalid-version',
      },
      {
        path: `${ROUTE_PREFIX}/release-notes?name=${encodeURIComponent('bad name')}&version=bad`,
        code: 'invalid-name',
      },
    ];
    for (const item of cases) {
      const res = await httpRequest({ port, path: item.path });
      assert.equal(res.status, 400, item.path);
      assert.equal(res.json.ok, false, item.path);
      assert.equal(res.json.error.code, item.code, item.path);
      assert.equal(typeof res.json.error.message, 'string', item.path);
      assert.ok(res.json.error.message.length > 0, item.path);
      assert.deepEqual(Object.keys(res.json), ['ok', 'error'], item.path);
      assert.deepEqual(Object.keys(res.json.error), ['code', 'message'], item.path);
      assertJsonHeaders(res);
    }
    assert.equal(service.calls.length, 0);
  } finally {
    await close();
  }
});

test('未知路径返回 404 JSON 与安全响应头（含前缀边界、编码路径与 .. 规范化）', async () => {
  const service = createStubService();
  const { port, close } = await startServer(createHandler(service));
  try {
    const paths = [
      '/',
      '/api/unknown',
      `${ROUTE_PREFIX}`,
      `${ROUTE_PREFIX}/`,
      `${ROUTE_PREFIX}/unknown`,
      `${ROUTE_PREFIX}/health/extra`,
      `${ROUTE_PREFIX}-other/health`,
      '/api/dsh-better-plugin-managementx/health',
      `${ROUTE_PREFIX}/%68ealth`,
      `${ROUTE_PREFIX}/../health`,
      `${ROUTE_PREFIX}/release-notes/extra`,
    ];
    for (const path of paths) {
      const res = await httpRequest({ port, path });
      assert.equal(res.status, 404, path);
      assert.equal(res.json.ok, false, path);
      assert.equal(res.json.error.code, 'not-found', path);
      assert.equal(typeof res.json.error.message, 'string', path);
      assertJsonHeaders(res);
    }
    assert.equal(service.calls.length, 0);
  } finally {
    await close();
  }
});

test('prefix 下的非 GET 请求返回 405 JSON 与 Allow: GET，不调用服务', async () => {
  const service = createStubService();
  const { port, close } = await startServer(createHandler(service));
  try {
    const cases = [
      { method: 'POST', path: `${ROUTE_PREFIX}/health` },
      { method: 'PUT', path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3` },
      { method: 'DELETE', path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3` },
      { method: 'OPTIONS', path: `${ROUTE_PREFIX}/health` },
      { method: 'PATCH', path: `${ROUTE_PREFIX}/unknown` },
    ];
    for (const item of cases) {
      const res = await httpRequest({ port, method: item.method, path: item.path });
      assert.equal(res.status, 405, `${item.method} ${item.path}`);
      assert.equal(res.headers.allow, 'GET', `${item.method} ${item.path}`);
      assert.equal(res.json.ok, false);
      assert.equal(res.json.error.code, 'method-not-allowed');
      assert.equal(typeof res.json.error.message, 'string');
      assertJsonHeaders(res);
    }
    // 前缀之外的 POST 仍是 404，不暴露为 405。
    const outside = await httpRequest({ port, method: 'POST', path: '/api/unknown' });
    assert.equal(outside.status, 404);
    assert.equal(outside.json.error.code, 'not-found');
    assert.equal(service.calls.length, 0);
  } finally {
    await close();
  }
});

test('本机校验：Host、sec-fetch-site、Origin 任一不合规都返回 403 JSON；合规的 dsh-app:// 等放行', async () => {
  const service = createStubService();
  const { port, close } = await startServer(createHandler(service));
  const health = `${ROUTE_PREFIX}/health`;
  try {
    const forbiddenCases = [
      { Host: 'evil.example' },
      { Host: 'localhost.evil.example' },
      { Host: `127.0.0.1:${port}`, 'sec-fetch-site': 'cross-site' },
      { Host: `127.0.0.1:${port}`, 'sec-fetch-site': 'CROSS-SITE' },
      { Host: `127.0.0.1:${port}`, Origin: 'http://evil.example' },
      { Host: `127.0.0.1:${port}`, Origin: `http://localhost:${port}` },
      { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port + 1}` },
      { Host: `127.0.0.1:${port}`, Origin: 'null' },
      { Host: `127.0.0.1:${port}`, Origin: 'not a url' },
      { Host: '127.0.0.1@evil.example' },
      { Host: '127.0.0.1/evil' },
      { Host: '127.0.0.1:notaport' },
    ];
    for (const headers of forbiddenCases) {
      const res = await httpRequest({ port, path: health, headers });
      assert.equal(res.status, 403, JSON.stringify(headers));
      assert.equal(res.json.ok, false, JSON.stringify(headers));
      assert.equal(res.json.error.code, 'forbidden', JSON.stringify(headers));
      assert.equal(typeof res.json.error.message, 'string');
      assert.deepEqual(Object.keys(res.json), ['ok', 'error']);
      assert.deepEqual(Object.keys(res.json.error), ['code', 'message']);
      assertJsonHeaders(res);
    }

    // 跨站请求即使路径未知也先被 403 拦截，不泄露路由信息。
    const unknownCrossSite = await httpRequest({
      port,
      path: '/whatever',
      headers: { Host: `127.0.0.1:${port}`, 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(unknownCrossSite.status, 403);
    assert.equal(unknownCrossSite.json.error.code, 'forbidden');

    const allowedCases = [
      { 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'none' },
      { 'sec-fetch-site': 'same-site' },
      { Origin: `http://127.0.0.1:${port}` },
      { Origin: `https://127.0.0.1:${port}` },
      { Origin: `dsh-app://127.0.0.1:${port}` },
      { Host: `localhost:${port}`, Origin: `dsh-app://localhost:${port}` },
      { Host: `[::1]:${port}`, Origin: `dsh-app://[::1]:${port}` },
      { Host: '127.0.0.1' },
      { Host: 'localhost' },
    ];
    for (const headers of allowedCases) {
      const reqHeaders = Object.keys(headers).some((key) => key.toLowerCase() === 'host')
        ? headers
        : { Host: `127.0.0.1:${port}`, ...headers };
      const res = await httpRequest({ port, path: health, headers: reqHeaders });
      assert.equal(res.status, 200, JSON.stringify(headers));
      assert.deepEqual(res.json, { ok: true, name: NAME, version: pkg.version });
    }
    assert.equal(service.calls.length, 0);
  } finally {
    await close();
  }
});

test('remoteAddress 校验：仅允许回环地址，缺失 socket/非本机地址返回 403（fake req/res）', async () => {
  const service = createStubService();
  const handler = createHandler(service, { version: '1.2.3' });
  const makeReq = (remoteAddress, extra = {}) => ({
    socket: remoteAddress === null ? undefined : { remoteAddress },
    headers: { host: '127.0.0.1', ...extra.headers },
    method: 'GET',
    url: extra.url ?? `${ROUTE_PREFIX}/health`,
  });
  const call = async (req) => {
    const res = createFakeResponse();
    await handler(req, res);
    return { status: res.statusCode, headers: res.headers, json: JSON.parse(res.body), raw: res.body };
  };

  for (const address of ['10.0.0.1', '192.168.1.2', '::ffff:10.0.0.1', '127.0.0.2', undefined, null]) {
    const res = await call(makeReq(address));
    assert.equal(res.status, 403, String(address));
    assert.equal(res.json.ok, false);
    assert.equal(res.json.error.code, 'forbidden');
    assert.equal(res.headers['Content-Type'], 'application/json; charset=utf-8');
  }
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    const res = await call(makeReq(address));
    assert.equal(res.status, 200, address);
    assert.deepEqual(res.json, { ok: true, name: NAME, version: '1.2.3' });
  }

  // 缺失 Host 或缺失 headers。
  const noHost = await call({
    socket: { remoteAddress: '127.0.0.1' },
    headers: {},
    method: 'GET',
    url: `${ROUTE_PREFIX}/health`,
  });
  assert.equal(noHost.status, 403);
  const noHeaders = await call({
    socket: { remoteAddress: '127.0.0.1' },
    method: 'GET',
    url: `${ROUTE_PREFIX}/health`,
  });
  assert.equal(noHeaders.status, 403);

  // 直接构造的未小写头名也能被识别。
  const capitalHeaders = await call({
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      Host: 'LOCALHOST:14735',
      'Sec-Fetch-Site': 'same-origin',
      Origin: 'dsh-app://localhost:14735',
    },
    method: 'GET',
    url: `${ROUTE_PREFIX}/health`,
  });
  assert.equal(capitalHeaders.status, 200);

  // 逗号合并的 sec-fetch-site 值中包含 cross-site 时拒绝。
  const multiSite = await call(
    makeReq('127.0.0.1', { headers: { 'sec-fetch-site': 'same-origin, cross-site' } }),
  );
  assert.equal(multiSite.status, 403);

  // 请求 URL 无法解析时仍安全返回 404 JSON（已通过本机校验之后）。
  const weirdUrl = await call(makeReq('127.0.0.1', { url: 'http://[' }));
  assert.equal(weirdUrl.status, 404);
  assert.equal(weirdUrl.json.error.code, 'not-found');

  assert.equal(service.calls.length, 0);
});

test('服务内部异常返回 500 固定 JSON，不泄漏堆栈或内部信息', async () => {
  const secret = 'ghp_INTERNAL_SECRET_123';
  const service = createStubService(() => {
    throw new Error(`boom ${secret} at /secret/path`);
  });
  const { port, close } = await startServer(createHandler(service));
  try {
    const res = await httpRequest({
      port,
      path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3`,
    });
    assert.equal(res.status, 500);
    assert.deepEqual(res.json, {
      ok: false,
      error: { code: 'internal', message: '更新说明服务内部错误' },
    });
    assert.equal(res.text.includes(secret), false);
    assert.equal(res.text.includes('secret'), false);
    assert.equal(res.text.includes('stack'), false);
    assert.equal(res.text.includes('boom'), false);
    assertJsonHeaders(res);
    assert.deepEqual(service.calls, [['demo', '1.2.3']]);
  } finally {
    await close();
  }

  // 服务返回非对象也视为内部异常，同样只给出固定 500。
  const invalidService = createStubService(() => undefined);
  const second = await startServer(createHandler(invalidService));
  try {
    const res = await httpRequest({
      port: second.port,
      path: `${ROUTE_PREFIX}/release-notes?name=demo&version=1.2.3`,
    });
    assert.equal(res.status, 500);
    assert.deepEqual(res.json, {
      ok: false,
      error: { code: 'internal', message: '更新说明服务内部错误' },
    });
    assertJsonHeaders(res);
  } finally {
    await second.close();
  }
});

// ---------------------------------------------------------------------------
// 八、插件入口 apply 与导出
// ---------------------------------------------------------------------------

test('apply 以 prefix 注册路由、effect 标签正确，并把 register 返回的 dispose 函数原样交出', async () => {
  let captured;
  let effectLabel;
  let effectResult;
  const dispose = () => {};
  const ctx = {
    effect(callback, label) {
      effectLabel = label;
      effectResult = callback();
      return effectResult;
    },
    webServer: {
      register(options) {
        captured = options;
        return dispose;
      },
    },
  };

  apply(ctx);

  assert.equal(effectLabel, 'better-plugin-management: /api/dsh-better-plugin-management');
  assert.equal(effectResult, dispose);
  assert.equal(captured.kind, 'prefix');
  assert.equal(captured.path, ROUTE_PREFIX);
  assert.equal(typeof captured.handler, 'function');

  // 捕获到的 handler 可直接响应本机 health 请求（不触发任何外部 fetch）。
  const res = createFakeResponse();
  await captured.handler(
    {
      socket: { remoteAddress: '::ffff:127.0.0.1' },
      headers: {
        host: 'localhost:12345',
        'sec-fetch-site': 'same-origin',
        origin: 'dsh-app://localhost:12345',
      },
      method: 'GET',
      url: `${ROUTE_PREFIX}/health`,
    },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, name: NAME, version: pkg.version });
});

test('模块导出契约：name、inject、createHandler、apply 与默认导出', () => {
  assert.equal(pluginName, 'better-plugin-management');
  assert.deepEqual(inject, ['webServer']);
  assert.equal(typeof createHandler, 'function');
  assert.equal(typeof apply, 'function');
  assert.equal(pluginDefault.name, 'better-plugin-management');
  assert.deepEqual(pluginDefault.inject, ['webServer']);
  assert.equal(pluginDefault.apply, apply);
  assert.equal(NAME, 'dsh-better-plugin-management');
  assert.equal(ROUTE_PREFIX, '/api/dsh-better-plugin-management');
});

// ---------------------------------------------------------------------------
// 九、更新前连通性预检路由
// ---------------------------------------------------------------------------

test('GET /preflight 返回 200 与服务报告，带安全响应头且不触发更新说明查询', async () => {
  const report = {
    ok: true,
    checkedAt: 1700000000000,
    problems: [
      { name: 'dsh-continuous-mode', spec: 'https://github.com/acme/dsh-continuous-mode/releases/latest/download/pkg.tgz', kind: 'url', target: 'https://github.com/acme/dsh-continuous-mode/releases/latest/download/pkg.tgz', host: 'github.com', reachable: true, status: 200, error: null, timeout: false },
    ],
    unreachable: 0,
  };
  let checks = 0;
  const service = createStubService();
  const { port, close } = await startServer(createHandler(service, {
    preflight: {
      async check() {
        checks += 1;
        return report;
      },
    },
  }));
  try {
    const res = await httpRequest({ port, path: `${ROUTE_PREFIX}/preflight` });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, report);
    assertJsonHeaders(res);
    assert.equal(checks, 1);
    assert.equal(service.calls.length, 0);

    const second = await httpRequest({ port, path: `${ROUTE_PREFIX}/preflight?ts=123` });
    assert.equal(second.status, 200);
    assert.deepEqual(second.json, report);
    assert.equal(checks, 2, '预检结果不缓存，每次请求都重新探测');
  } finally {
    await close();
  }
});

test('预检服务缺失、抛错或返回非对象时返回 200 的降级报告', async () => {
  const cases = [
    [{}, 'preflight-unavailable'],
    [{ preflight: { async check() { throw new Error('boom') } } }, 'preflight-failed'],
    [{ preflight: { async check() { return null } } }, 'preflight-failed'],
    [{ preflight: { async check() { return 'nope' } } }, 'preflight-failed'],
  ];
  for (const [options, code] of cases) {
    const { port, close } = await startServer(createHandler(createStubService(), options));
    try {
      const res = await httpRequest({ port, path: `${ROUTE_PREFIX}/preflight` });
      assert.equal(res.status, 200, code);
      assertJsonHeaders(res);
      assert.equal(res.json.ok, false, code);
      assert.deepEqual(res.json.problems, [], code);
      assert.equal(res.json.unreachable, undefined, code);
      assert.equal(res.json.error.code, code);
      assert.equal(typeof res.json.checkedAt, 'number');
      assert.equal(typeof res.json.error.message, 'string');
    } finally {
      await close();
    }
  }
});

test('POST /preflight 命中通用 405，非本机 Host 命中 403，且都不调用预检服务', async () => {
  let checks = 0;
  const preflight = { async check() { checks += 1; return { ok: true, checkedAt: 1, problems: [], unreachable: 0 } } };
  const { port, close } = await startServer(createHandler(createStubService(), { preflight }));
  try {
    const post = await httpRequest({ port, method: 'POST', path: `${ROUTE_PREFIX}/preflight` });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET');
    assert.equal(post.json.error.code, 'method-not-allowed');

    const foreign = await httpRequest({ port, path: `${ROUTE_PREFIX}/preflight`, headers: { Host: 'evil.example' } });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.json.error.code, 'forbidden');
    assert.equal(checks, 0);
  } finally {
    await close();
  }
});

test('apply 从 profileContext.dir 接线预检服务：扫描 profile 的 package.json 并返回真实结论', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bpm-preflight-'));
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: {
        'registry-only': '^1.0.0',
        'local-bundle': 'file:C:/bundles/local.tgz',
        'linked-bundle': 'link:D:/skill',
      },
    }), 'utf8');
    let captured;
    const ctx = {
      get(name) {
        return name === 'profileContext' ? { dir, runtimeVersion: '0.4.1-alpha.1' } : undefined;
      },
      effect(callback, label) {
        assert.equal(label, 'better-plugin-management: /api/dsh-better-plugin-management');
        return callback();
      },
      webServer: {
        register(options) {
          captured = options;
          return () => {};
        },
      },
    };
    apply(ctx);
    const res = createFakeResponse();
    await captured.handler(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:12345', 'sec-fetch-site': 'same-origin' },
        method: 'GET',
        url: `${ROUTE_PREFIX}/preflight`,
      },
      res,
    );
    assert.equal(res.statusCode, 200);
    const report = JSON.parse(res.body);
    assert.equal(report.ok, true);
    assert.equal(report.profileDir, dir);
    assert.deepEqual(report.problems, [], 'registry、file: 与 link: 依赖都不需要联网探测');
    assert.equal(report.unreachable, 0);
    assert.equal(typeof report.checkedAt, 'number');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
