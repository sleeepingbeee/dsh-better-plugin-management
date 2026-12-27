// 宿主端「更新说明」纯逻辑实现：不依赖 Cordis，所有外部依赖均可注入，便于离线测试。
// 流程：npm registry 精确版本 manifest -> 解析 GitHub 仓库 -> GitHub Releases 列表按 tag 精确匹配版本。

export const NAME = 'dsh-better-plugin-management';
export const ROUTE_PREFIX = '/api/dsh-better-plugin-management';

const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_VERSION_LENGTH = 128;
const GITHUB_API_ORIGIN = 'https://api.github.com';
// 首次请求 1 页，之后依据 Link rel="next" 最多再翻 3 页。
const MAX_RELEASE_PAGES = 4;
const GITHUB_TOKEN_KEYS = [
  'DSH_BETTER_PLUGIN_MANAGEMENT_GITHUB_TOKEN',
  'DSH_GITHUB_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
];

const PACKAGE_SEGMENT_RE = /^[a-z0-9][a-z0-9._~-]*$/;
const SCOPED_PACKAGE_RE = /^@([a-z0-9][a-z0-9._~-]*)\/([a-z0-9][a-z0-9._~-]*)$/;
// 严格 semver 2.0.0（数字标识符不允许前导零）。
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]+$/;
const MAX_REPO_PART_LENGTH = 100;

/**
 * 校验 npm 包名是否安全。
 * 规则：字母数字开头、仅 [a-z0-9._~-]、可选一个 @scope/name 的作用域斜杠、总长 <= 214、禁止 ".."。
 */
export function isValidPackageName(name) {
  if (typeof name !== 'string') return false;
  if (name.length === 0 || name.length > MAX_PACKAGE_NAME_LENGTH) return false;
  if (name.includes('..')) return false;
  if (name.startsWith('@')) return SCOPED_PACKAGE_RE.test(name);
  return PACKAGE_SEGMENT_RE.test(name);
}

/** 校验严格 semver（主.次.补丁，可选 -prerelease 与 +build），长度上限 128。 */
export function isValidVersion(version) {
  if (typeof version !== 'string') return false;
  if (version.length === 0 || version.length > MAX_VERSION_LENGTH) return false;
  return SEMVER_RE.test(version);
}

function isValidOwner(owner) {
  return (
    typeof owner === 'string' &&
    owner.length > 0 &&
    owner.length <= MAX_REPO_PART_LENGTH &&
    OWNER_RE.test(owner)
  );
}

function isValidRepoName(repo) {
  return (
    typeof repo === 'string' &&
    repo.length > 0 &&
    repo.length <= MAX_REPO_PART_LENGTH &&
    REPO_RE.test(repo) &&
    repo !== '.' &&
    repo !== '..' &&
    !repo.includes('..')
  );
}

function makeRepository(owner, repo) {
  return {
    host: 'github.com',
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`,
  };
}

// 只取路径前两段作为 owner/repo，去掉 .git 与多余路径/query/hash；只做字符白名单校验，不解码。
function parseGitHubPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2) return null;
  const owner = segments[0];
  const rawRepo = segments[1];
  const repo = rawRepo.replace(/\.git$/i, '');
  if (!isValidOwner(owner) || !isValidRepoName(repo)) return null;
  return makeRepository(owner, repo);
}

/**
 * 解析 npm manifest 的 repository 字段为规范化 GitHub 仓库信息；非 GitHub 或无效返回 null。
 * 支持：github:owner/repo、owner/repo、git+https://github.com/...、https://github.com/...、
 * git://github.com/...、git@github.com:owner/repo.git、ssh://git@github.com/owner/repo.git、
 * git+ssh://...、https://www.github.com/...、github.com/owner/repo，以及 { url, type } 对象。
 */
export function parseGitHubRepository(repository) {
  let raw;
  if (typeof repository === 'string') {
    raw = repository;
  } else if (repository && typeof repository === 'object' && !Array.isArray(repository)) {
    if (typeof repository.url !== 'string') return null;
    raw = repository.url;
  } else {
    return null;
  }
  if (raw.length === 0 || raw.length > 2048) return null;
  // 空白/控制字符（含首尾空格与换行）与反斜杠一律拒绝，避免 URL 解析歧义与主机混淆。
  if (/[\s\u0000-\u001f\u007f]/.test(raw) || raw.includes('\\')) return null;

  // 在 URL 规范化之前检查原始路径中的 "." / ".." 段，拒绝路径穿越尝试。
  const withoutQuery = raw.split('#')[0].split('?')[0];
  if (withoutQuery.split('/').some((segment) => segment === '.' || segment === '..')) return null;

  let value = raw;
  // 去掉 npm 的 git+ 包装前缀（git+https://、git+ssh:// 等）。
  if (/^git\+/i.test(value)) value = value.slice(4);

  // github:owner/repo 简写（可带 #fragment / ?query，直接忽略）。
  if (/^github:/i.test(value)) {
    const rest = value.slice('github:'.length).split('#')[0].split('?')[0];
    return parseGitHubPath(rest);
  }

  // 带 "://" 的标准 URL。
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    const protocol = parsed.protocol.toLowerCase();
    if (
      protocol !== 'https:' &&
      protocol !== 'http:' &&
      protocol !== 'git:' &&
      protocol !== 'ssh:'
    ) {
      return null;
    }
    // 只看 hostname（忽略 userinfo/端口），必须精确为 github.com 或 www.github.com。
    if (!GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parseGitHubPath(parsed.pathname);
  }

  // scp 风格：git@github.com:owner/repo.git（也兼容 github.com:owner/repo）。
  const scpMatch = /^([^@/\s:]+@)?([^@/\s:]+):(.+)$/.exec(value);
  if (scpMatch) {
    const host = scpMatch[2].toLowerCase();
    if (!GITHUB_HOSTS.has(host)) return null;
    const rest = scpMatch[3].split('#')[0].split('?')[0];
    return parseGitHubPath(rest);
  }

  // 简写：owner/repo，或省略协议的 github.com/owner/repo（含 www.github.com）。
  let shorthand = value.split('#')[0].split('?')[0];
  const bareHostMatch = /^(?:www\.)?github\.com\/(.+)$/i.exec(shorthand);
  if (bareHostMatch) shorthand = bareHostMatch[1];
  return parseGitHubPath(shorthand);
}

// 去掉版本号前可选的 v/V 前缀（仅当 v 后紧跟数字时）。
function stripLeadingV(token) {
  return /^[vV]\d/.test(token) ? token.slice(1) : token;
}

// 作用域包的 basename：@scope/pkg -> pkg；普通包保持不变。
function packageBaseName(packageName) {
  if (packageName.startsWith('@') && packageName.includes('/')) {
    return packageName.slice(packageName.indexOf('/') + 1);
  }
  return packageName;
}

/**
 * 判断 GitHub tag 是否表示给定版本号（精确匹配，不做范围/规范化比较）。
 * 覆盖：v1.2.3、1.2.3、pkg@1.2.3、@scope/pkg@1.2.3、pkg-v1.2.3、pkg-1.2.3、
 * packages/pkg/v1.2.3、packages/pkg-v1.2.3、packages/pkg@1.2.3、@scope/pkg-v1.2.3 等。
 * 提供 packageName 时，带包名前缀/路径前缀的形式必须与该包对应；纯版本 tag 与版本号路径始终匹配。
 */
export function tagMatchesVersion(tag, version, packageName) {
  if (typeof tag !== 'string' || typeof version !== 'string') return false;
  if (!isValidVersion(version)) return false;
  if (tag.length === 0 || tag.length > 1024) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(tag)) return false;

  const hasPackage = packageName !== undefined && packageName !== null && packageName !== '';
  if (hasPackage && (typeof packageName !== 'string' || !isValidPackageName(packageName))) {
    return false;
  }

  const isExactVersion = (token) => stripLeadingV(token) === version;

  // 1) 整个 tag 就是版本号（允许 v 前缀）。
  if (isExactVersion(tag)) return true;

  // 拆分出路径前缀与最后一段；以 @ 开头的 tag 先识别出作用域，避免把 @scope/ 当成路径。
  let isScopedTag = false;
  let lastSegment = tag;
  let pathSegments = [];
  if (tag.startsWith('@')) {
    const firstSlash = tag.indexOf('/');
    if (firstSlash > 0) {
      isScopedTag = true;
      const scope = tag.slice(0, firstSlash);
      const restSegments = tag.slice(firstSlash + 1).split('/');
      lastSegment = restSegments[restSegments.length - 1];
      pathSegments = [scope, ...restSegments.slice(0, -1)];
    }
  } else {
    const segments = tag.split('/');
    lastSegment = segments[segments.length - 1];
    pathSegments = segments.slice(0, -1);
  }
  const hasPathPrefix = pathSegments.length > 0;
  const baseName = hasPackage ? packageBaseName(packageName) : null;

  // 2) 路径前缀 + 纯版本号：packages/pkg/v1.2.3。提供包名时要求路径中出现包名或 basename。
  if (hasPathPrefix && isExactVersion(lastSegment)) {
    if (!hasPackage) return true;
    if (pathSegments.some((segment) => segment === packageName || segment === baseName)) return true;
  }

  // 包名前缀（@ 之前的部分）是否对应当前包。
  const prefixMatchesPackage = (prefix) => {
    if (!hasPackage) {
      if (isValidPackageName(prefix)) return true;
      // monorepo 路径前缀：packages/pkg（前缀本身不是合法包名，但最后一段是）。
      if (!prefix.startsWith('@') && prefix.includes('/')) {
        const segment = prefix.slice(prefix.lastIndexOf('/') + 1);
        return isValidPackageName(segment);
      }
      return false;
    }
    // 完整等于包名（含 @scope/pkg@1.2.3 这种作用域包）。
    if (prefix === packageName) return true;
    // 路径前缀 lastSegment：packages/pkg@1.2.3 对应 pkg 或 @scope/pkg。
    // 注意：以 @ 开头的作用域前缀只接受完整相等，避免 @scope/pkg@1.2.3 误配普通包 pkg。
    if (!prefix.startsWith('@') && prefix.includes('/')) {
      const segment = prefix.slice(prefix.lastIndexOf('/') + 1);
      if (segment === packageName || segment === baseName) return true;
    }
    return false;
  };

  // 3) pkg@1.2.3 / @scope/pkg@1.2.3 / packages/pkg@1.2.3。
  const atIndex = tag.lastIndexOf('@');
  if (atIndex > 0) {
    const prefix = tag.slice(0, atIndex);
    const rest = tag.slice(atIndex + 1);
    if (isExactVersion(rest) && prefixMatchesPackage(prefix)) return true;
  }

  // 4) pkg-v1.2.3 / pkg-1.2.3 / packages/pkg-v1.2.3 / @scope/pkg-v1.2.3。
  // 以 @ 开头的作用域 tag 不剥离作用域再匹配，防止 @scope/pkg-1.2.3 误配普通包 pkg。
  const candidates =
    hasPathPrefix && !isScopedTag ? [tag, lastSegment] : [tag];
  for (const candidate of candidates) {
    for (const lead of ['-', '-v', '-V']) {
      const suffix = `${lead}${version}`;
      if (!candidate.endsWith(suffix)) continue;
      const prefix = candidate.slice(0, candidate.length - suffix.length);
      if (prefix.length === 0) continue;
      if (hasPackage) {
        if (prefix === packageName) return true;
      } else if (isValidPackageName(prefix)) {
        return true;
      }
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// 更新说明服务
// ---------------------------------------------------------------------------

function buildNpmLink(name, version) {
  // scoped 包保留 @scope/name 字面形式；name/version 均已白名单校验，路径安全。
  return `https://www.npmjs.com/package/${name}/v/${version}`;
}

function isTimeoutError(error) {
  if (!error) return false;
  const names = new Set(['TimeoutError', 'TimeOutError', 'AbortError']);
  if (typeof error.name === 'string' && names.has(error.name)) return true;
  if (error.code === 'ABORT_ERR' || error.code === 'ETIMEDOUT') return true;
  if (error.cause && error.cause !== error && typeof error.cause.name === 'string') {
    if (names.has(error.cause.name)) return true;
  }
  return false;
}

function getResponseHeader(response, name) {
  const headers = response && response.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    try {
      const value = headers.get(name);
      return value === undefined ? null : value;
    } catch {
      return null;
    }
  }
  if (typeof headers === 'object') {
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) {
        const value = headers[key];
        return value === undefined ? null : String(value);
      }
    }
  }
  return null;
}

function isOkResponse(response) {
  if (!response || typeof response !== 'object') return false;
  if (typeof response.ok === 'boolean') return response.ok;
  return (
    typeof response.status === 'number' && response.status >= 200 && response.status < 300
  );
}

// 读取响应体并解析 JSON；读取 body 时因超时中止同样归类为 timeout。
// 优先用 text()，同时保留原始文本，便于 403 的非 JSON 文本里识别 rate limit。
async function readJsonResponse(response) {
  if (!response || typeof response !== 'object') {
    return { ok: false, value: undefined, text: '', timeout: false };
  }
  try {
    if (typeof response.text === 'function') {
      const text = await response.text();
      try {
        return { ok: true, value: JSON.parse(text), text, timeout: false };
      } catch {
        return { ok: false, value: undefined, text, timeout: false };
      }
    }
    if (typeof response.json === 'function') {
      return { ok: true, value: await response.json(), text: '', timeout: false };
    }
  } catch (error) {
    return {
      ok: false,
      value: undefined,
      text: '',
      timeout: isTimeoutError(error),
    };
  }
  return { ok: false, value: undefined, text: '', timeout: false };
}

function httpDetail(status) {
  return typeof status === 'number' && Number.isFinite(status) ? `HTTP ${status}` : 'request-failed';
}

// 从 GitHub 的 Link 响应头中提取 rel="next" 的 URL（可能与其他 rel 共存）。
function extractNextLink(linkHeader) {
  if (typeof linkHeader !== 'string' || linkHeader.length === 0) return null;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]*)>\s*;\s*(.*)$/.exec(part.trim());
    if (!match) continue;
    const relMatch = /(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;,]+))/i.exec(match[2]);
    const relValue = relMatch && (relMatch[1] ?? relMatch[2] ?? relMatch[3]);
    if (!relValue) continue;
    if (relValue.split(/\s+/).some((value) => value.toLowerCase() === 'next')) {
      return match[1];
    }
  }
  return null;
}

// 只允许跟随 GitHub API 同源、且指向 releases 列表的下一页链接，防止通过 Link 头做 SSRF。
function safeNextPageUrl(rawUrl, repository) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 4096) return null;
  let url;
  try {
    url = new URL(rawUrl, GITHUB_API_ORIGIN);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.origin !== GITHUB_API_ORIGIN) return null;
  if (url.username || url.password) return null;
  const path = url.pathname.toLowerCase();
  const expectedRepoPath =
    `/repos/${repository.owner}/${repository.repo}/releases`.toLowerCase();
  const isRepoReleases = path === expectedRepoPath;
  const isByIdReleases = /^\/repositories\/\d+\/releases$/.test(path);
  if (!isRepoReleases && !isByIdReleases) return null;
  return url.toString();
}

function cloneNotes(notes) {
  return {
    ...notes,
    repository: notes.repository ? { ...notes.repository } : null,
    release: notes.release ? { ...notes.release } : null,
    links: { ...notes.links },
  };
}

/**
 * 创建更新说明服务。
 * lookup(name, version) 永远 resolve 一个规范化对象（参数非法时抛 TypeError）；
 * 网络/解析错误全部映射为 fallback 结果，不向调用方抛出。
 */
export function createReleaseNotesService({
  fetchImpl = globalThis.fetch,
  env = process.env,
  now = () => Date.now(),
  timeoutMs = 10000,
  ttlMs = 600000,
  failureTtlMs = 30000,
  maxCacheEntries = 200,
  maxBodyChars = 60000,
} = {}) {
  const cache = new Map();
  const inFlight = new Map();
  let epoch = 0;

  const cacheLimit = Number.isFinite(maxCacheEntries)
    ? Math.max(0, Math.floor(maxCacheEntries))
    : 200;
  const bodyLimit = Number.isFinite(maxBodyChars) ? Math.max(0, Math.floor(maxBodyChars)) : 60000;
  const successTtl = Number.isFinite(ttlMs) ? ttlMs : 600000;
  const failureTtl = Number.isFinite(failureTtlMs) ? failureTtlMs : 30000;
  const environment = env && typeof env === 'object' ? env : {};

  function readGitHubToken() {
    for (const key of GITHUB_TOKEN_KEYS) {
      const value = environment[key];
      // 与 || 语义一致：空字符串/假值继续看下一个变量。
      if (typeof value === 'string' ? value.length > 0 : Boolean(value)) {
        return String(value);
      }
    }
    return '';
  }

  function buildGitHubHeaders() {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': NAME,
    };
    const token = readGitHubToken();
    // 仅在存在 token 时发送；token 绝不进入返回值、错误或 detail。
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  function fallbackResult(name, version, reason, detail = null, repository = null) {
    const repoCopy = repository
      ? {
          host: 'github.com',
          owner: repository.owner,
          repo: repository.repo,
          url: repository.url,
        }
      : null;
    return {
      // lookup 只要给出了规范化结果（包括降级）就视为调用成功；是否命中 GitHub 由 source/reason 表示。
      ok: true,
      name,
      version,
      source: 'fallback',
      reason,
      detail: detail ?? null,
      repository: repoCopy,
      release: null,
      links: {
        npm: buildNpmLink(name, version),
        repository: repoCopy ? repoCopy.url : null,
        releases: repoCopy ? `https://github.com/${repoCopy.owner}/${repoCopy.repo}/releases` : null,
      },
    };
  }

  function buildRelease(raw, repository) {
    const tagName = typeof raw.tag_name === 'string' ? raw.tag_name : '';
    const rawBody = typeof raw.body === 'string' ? raw.body : '';
    const truncated = rawBody.length > bodyLimit;
    const body = truncated ? rawBody.slice(0, bodyLimit) : rawBody;

    let url = '';
    if (typeof raw.html_url === 'string' && raw.html_url.length > 0) {
      try {
        const parsed = new URL(raw.html_url);
        // 只接受无凭据、默认端口的 https://github.com（或 www.github.com，规范化为 github.com）。
        if (
          parsed.protocol === 'https:' &&
          !parsed.username &&
          !parsed.password &&
          parsed.port === '' &&
          (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com')
        ) {
          parsed.hostname = 'github.com';
          url = parsed.toString();
        }
      } catch {
        // 非法 html_url 时回落为自行构造的 GitHub 链接。
      }
    }
    if (!url) {
      url = `https://github.com/${repository.owner}/${repository.repo}/releases/tag/${encodeURIComponent(tagName)}`;
    }

    return {
      tagName,
      name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : tagName,
      url,
      publishedAt: typeof raw.published_at === 'string' ? raw.published_at : null,
      body,
      truncated,
      prerelease: Boolean(raw.prerelease),
    };
  }

  function successResult(name, version, repository, raw) {
    const repoCopy = {
      host: 'github.com',
      owner: repository.owner,
      repo: repository.repo,
      url: repository.url,
    };
    return {
      ok: true,
      name,
      version,
      source: 'github-release',
      reason: null,
      detail: null,
      repository: repoCopy,
      release: buildRelease(raw, repoCopy),
      links: {
        npm: buildNpmLink(name, version),
        repository: repoCopy.url,
        releases: `https://github.com/${repoCopy.owner}/${repoCopy.repo}/releases`,
      },
    };
  }

  // 发起一次带超时的 GET；返回 { kind: 'response', response } / 'timeout' / 'network'。
  async function requestJson(url, headers) {
    let signal;
    try {
      signal = AbortSignal.timeout(timeoutMs);
    } catch {
      return { kind: 'network' };
    }
    let response;
    try {
      response = await fetchImpl(url, { method: 'GET', headers, signal });
    } catch (error) {
      return { kind: isTimeoutError(error) ? 'timeout' : 'network' };
    }
    return { kind: 'response', response };
  }

  async function resolveNotes(name, version) {
    if (typeof fetchImpl !== 'function') {
      return fallbackResult(name, version, 'registry-error', 'fetch-unavailable');
    }

    // 1) npm registry：GET https://registry.npmjs.org/<name>/<version>（scoped 的 / 编码为 %2f）。
    const npmUrl = `https://registry.npmjs.org/${name.replace(/\//g, '%2f')}/${version}`;
    const npmRequest = await requestJson(npmUrl, {
      Accept: 'application/json',
      'User-Agent': NAME,
    });
    if (npmRequest.kind === 'timeout') return fallbackResult(name, version, 'timeout', 'timeout');
    if (npmRequest.kind !== 'response') {
      return fallbackResult(name, version, 'registry-error', 'network-error');
    }
    const npmResponse = npmRequest.response;
    if (!isOkResponse(npmResponse)) {
      return fallbackResult(
        name,
        version,
        'registry-error',
        httpDetail(npmResponse && npmResponse.status),
      );
    }
    const manifestParsed = await readJsonResponse(npmResponse);
    if (manifestParsed.timeout) return fallbackResult(name, version, 'timeout', 'timeout');
    if (
      !manifestParsed.ok ||
      manifestParsed.value === null ||
      typeof manifestParsed.value !== 'object' ||
      Array.isArray(manifestParsed.value)
    ) {
      return fallbackResult(name, version, 'registry-error', 'invalid-json');
    }
    const manifest = manifestParsed.value;

    // 2) manifest.repository：缺失 -> no-repository；存在但非 GitHub/无效 -> not-github。
    const repoField = manifest.repository;
    const hasRepoField =
      repoField !== undefined &&
      repoField !== null &&
      !(typeof repoField === 'string' && repoField.trim().length === 0);
    if (!hasRepoField) return fallbackResult(name, version, 'no-repository', null);
    const repository = parseGitHubRepository(repoField);
    if (!repository) return fallbackResult(name, version, 'not-github', null);

    // 3) GitHub Releases：按 Link rel="next" 翻页，最多 4 页（首次 + 3 次下一页）。
    let nextUrl = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/releases?per_page=100`;
    for (let page = 0; page < MAX_RELEASE_PAGES && nextUrl; page += 1) {
      const githubRequest = await requestJson(nextUrl, buildGitHubHeaders());
      if (githubRequest.kind === 'timeout') {
        return fallbackResult(name, version, 'timeout', 'timeout', repository);
      }
      if (githubRequest.kind !== 'response') {
        return fallbackResult(name, version, 'github-error', 'network-error', repository);
      }
      const response = githubRequest.response;
      if (!isOkResponse(response)) {
        const status = response && typeof response.status === 'number' ? response.status : null;
        if (status === 401) {
          return fallbackResult(name, version, 'github-unauthorized', 'HTTP 401', repository);
        }
        if (status === 429) {
          return fallbackResult(name, version, 'rate-limited', 'HTTP 429', repository);
        }
        if (status === 403) {
          const remaining = getResponseHeader(response, 'x-ratelimit-remaining');
          let rateLimited = remaining !== null && String(remaining).trim() === '0';
          if (!rateLimited) {
            // 次级限流可能没有 x-ratelimit-remaining: 0，需要读取 JSON 的 message 判断。
            const body = await readJsonResponse(response);
            if (body.timeout) {
              return fallbackResult(name, version, 'timeout', 'timeout', repository);
            }
            const message =
              body.ok &&
              body.value &&
              typeof body.value === 'object' &&
              typeof body.value.message === 'string'
                ? body.value.message
                : typeof body.text === 'string'
                  ? body.text
                  : '';
            rateLimited = /rate limit/i.test(message);
          }
          return fallbackResult(
            name,
            version,
            rateLimited ? 'rate-limited' : 'github-error',
            'HTTP 403',
            repository,
          );
        }
        return fallbackResult(name, version, 'github-error', httpDetail(status), repository);
      }

      const parsed = await readJsonResponse(response);
      if (parsed.timeout) {
        return fallbackResult(name, version, 'timeout', 'timeout', repository);
      }
      if (!parsed.ok) {
        return fallbackResult(name, version, 'github-error', 'invalid-json', repository);
      }
      if (!Array.isArray(parsed.value)) {
        return fallbackResult(name, version, 'github-error', 'invalid-response', repository);
      }
      for (const release of parsed.value) {
        if (!release || typeof release !== 'object' || release.draft === true) continue;
        if (typeof release.tag_name !== 'string') continue;
        if (tagMatchesVersion(release.tag_name, version, name)) {
          return successResult(name, version, repository, release);
        }
      }

      const nextLink = extractNextLink(getResponseHeader(response, 'link'));
      nextUrl = nextLink ? safeNextPageUrl(nextLink, repository) : null;
      // Link 指向非同源/非 releases 路径时 safeNextPageUrl 返回 null，停止翻页，不发起请求。
    }

    return fallbackResult(name, version, 'no-release', null, repository);
  }

  function cacheGet(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (now() >= entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    return entry.value;
  }

  function cacheSet(key, value) {
    if (cacheLimit <= 0) return;
    if (cache.has(key)) cache.delete(key);
    // Map 按插入顺序淘汰：新写入的键位于末尾，超限时删除最早的键。
    cache.set(key, {
      value,
      expiresAt: now() + (value.source === 'github-release' ? successTtl : failureTtl),
    });
    while (cache.size > cacheLimit) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }

  async function lookup(name, version) {
    if (typeof name !== 'string' || !isValidPackageName(name)) {
      throw new TypeError('无效的 npm 包名');
    }
    if (typeof version !== 'string' || !isValidVersion(version)) {
      throw new TypeError('无效的版本号');
    }

    const key = `${name}@${version}`;
    const cached = cacheGet(key);
    if (cached) return cloneNotes(cached);

    // 同一缓存键的并发请求合并为一次进行中的 lookup。
    const pending = inFlight.get(key);
    if (pending) return pending.then(cloneNotes);

    const startEpoch = epoch;
    const task = (async () => {
      let result;
      try {
        result = await resolveNotes(name, version);
      } catch {
        // 兜底：任何未预期错误也不向调用方抛出，且不带出内部信息。
        result = fallbackResult(name, version, 'github-error', 'internal-error');
      }
      if (epoch === startEpoch) {
        try {
          cacheSet(key, result);
        } catch {
          // 缓存写入异常不影响本次结果返回。
        }
      }
      return result;
    })();

    inFlight.set(key, task);
    try {
      const result = await task;
      return cloneNotes(result);
    } finally {
      if (inFlight.get(key) === task) inFlight.delete(key);
    }
  }

  function clearCache() {
    cache.clear();
    inFlight.clear();
    epoch += 1;
  }

  return { lookup, clearCache };
}
