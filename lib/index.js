// Cordis 宿主入口：只向本机 GUI 暴露只读的更新说明 HTTP 接口。
import { readFileSync } from 'node:fs';
import {
  NAME,
  ROUTE_PREFIX,
  createReleaseNotesService,
  isValidPackageName,
  isValidVersion,
} from './release-notes.js';
import { createPreflightService } from './preflight.js';

// 读取包版本供 health 接口使用（不依赖 JSON 导入属性，兼容 Node >= 22）。
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const name = 'better-plugin-management';
export const inject = ['webServer'];

const HEALTH_PATH = `${ROUTE_PREFIX}/health`;
const RELEASE_NOTES_PATH = `${ROUTE_PREFIX}/release-notes`;
const PREFLIGHT_PATH = `${ROUTE_PREFIX}/preflight`;
const INTERNAL_ERROR_MESSAGE = '更新说明服务内部错误';

const LOCAL_REMOTE_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

function errorBody(code, message) {
  return { ok: false, error: { code, message } };
}

// Node 会把 req.headers 的键小写化；这里额外兼容测试里直接构造的未小写头名。
function getHeader(headers, lowerName) {
  if (!headers || typeof headers !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(headers, lowerName)) return headers[lowerName];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lowerName) return headers[key];
  }
  return undefined;
}

// 本机 GUI 请求校验：仅回环地址 + 回环 Host + 非跨站 sec-fetch-site + Origin host 一致。
function isTrustedLocalRequest(req) {
  const remoteAddress = req && req.socket && req.socket.remoteAddress;
  if (typeof remoteAddress !== 'string' || !LOCAL_REMOTE_ADDRESSES.has(remoteAddress)) {
    return false;
  }
  const headers = req.headers;
  if (!headers || typeof headers !== 'object') return false;

  const hostHeader = getHeader(headers, 'host');
  if (typeof hostHeader !== 'string' || hostHeader.length === 0 || hostHeader.length > 255) {
    return false;
  }
  // 拒绝空白、路径、userinfo 分隔符等，避免 Host 解析歧义。
  if (/[\s/\\@?#,]/.test(hostHeader)) return false;
  let hostUrl;
  try {
    hostUrl = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  if (!LOCAL_HOSTNAMES.has(hostUrl.hostname.toLowerCase())) return false;

  const fetchSite = getHeader(headers, 'sec-fetch-site');
  if (fetchSite !== undefined) {
    const values = Array.isArray(fetchSite) ? fetchSite : [fetchSite];
    for (const value of values) {
      const text = String(value);
      // 同时处理重复头被合并成逗号分隔列表的情况。
      if (text.split(',').some((part) => part.trim().toLowerCase() === 'cross-site')) {
        return false;
      }
    }
  }

  const origin = getHeader(headers, 'origin');
  if (origin !== undefined) {
    if (typeof origin !== 'string' || origin.length === 0 || origin.length > 2048) return false;
    let originUrl;
    try {
      originUrl = new URL(origin);
    } catch {
      return false;
    }
    // 只比较 host（含端口），不比较协议：桌面 renderer 的 Origin 可能是 dsh-app://。
    if (originUrl.host.toLowerCase() !== hostUrl.host.toLowerCase()) return false;
  }

  return true;
}

function sendJson(res, status, body, extraHeaders = undefined) {
  const payload = JSON.stringify(body);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(Buffer.byteLength(payload)),
  };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  res.writeHead(status, headers);
  res.end(payload);
}

/**
 * 创建宿主 HTTP handler。
 * @param {{ lookup(name: string, version: string): Promise<object> }} service 更新说明服务
 * @param {{ version?: string, preflight?: { check(): Promise<object> } | null }} [options]
 *   version 默认取 package.json 的 version；preflight 为更新前自检服务
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createHandler(service, { version = pkg.version, preflight = null } = {}) {
  return async function handler(req, res) {
    try {
      // 安全校验先于路由：任何非本机来源的请求一律 403，不泄露路由是否存在。
      if (!isTrustedLocalRequest(req)) {
        sendJson(res, 403, errorBody('forbidden', '仅允许来自本机界面的请求'));
        return;
      }

      let url;
      try {
        const rawUrl = req && typeof req.url === 'string' ? req.url : '';
        url = new URL(rawUrl, 'http://localhost');
      } catch {
        sendJson(res, 404, errorBody('not-found', '接口不存在'));
        return;
      }
      const pathname = url.pathname;
      const underPrefix =
        pathname === ROUTE_PREFIX || pathname.startsWith(`${ROUTE_PREFIX}/`);
      if (!underPrefix) {
        sendJson(res, 404, errorBody('not-found', '接口不存在'));
        return;
      }

      if (req.method !== 'GET') {
        sendJson(res, 405, errorBody('method-not-allowed', '仅支持 GET 请求'), { Allow: 'GET' });
        return;
      }

      if (pathname === HEALTH_PATH) {
        // health 的 name 使用包名（即发布到 npm 的 dsh-better-plugin-management）。
        sendJson(res, 200, { ok: true, name: NAME, version });
        return;
      }

      if (pathname === RELEASE_NOTES_PATH) {
        // 重复查询参数取第一个值（URLSearchParams.get 的语义），非法值直接拒绝。
        const nameParam = url.searchParams.get('name');
        const versionParam = url.searchParams.get('version');
        if (nameParam === null || versionParam === null) {
          sendJson(res, 400, errorBody('invalid-request', '缺少 name 或 version 参数'));
          return;
        }
        if (!isValidPackageName(nameParam)) {
          sendJson(res, 400, errorBody('invalid-name', '无效的 npm 包名'));
          return;
        }
        if (!isValidVersion(versionParam)) {
          sendJson(res, 400, errorBody('invalid-version', '无效的版本号'));
          return;
        }
        const notes = await service.lookup(nameParam, versionParam);
        if (notes === null || typeof notes !== 'object') {
          throw new Error('更新说明服务返回了无效结果');
        }
        sendJson(res, 200, notes);
        return;
      }

      if (pathname === PREFLIGHT_PATH) {
        // 只读：扫描 profile 的远程依赖探测连通性，不修改任何文件，也不缓存结果，
        // 让用户的「重新检查」总能拿到最新结论。
        if (preflight === null || typeof preflight !== 'object' || typeof preflight.check !== 'function') {
          sendJson(res, 200, {
            ok: false,
            checkedAt: Date.now(),
            problems: [],
            error: { code: 'preflight-unavailable', message: '更新前自检服务不可用' },
          });
          return;
        }
        let report;
        try {
          report = await preflight.check();
        } catch {
          report = null;
        }
        if (report === null || typeof report !== 'object') {
          sendJson(res, 200, {
            ok: false,
            checkedAt: Date.now(),
            problems: [],
            error: { code: 'preflight-failed', message: '更新前自检失败' },
          });
          return;
        }
        sendJson(res, 200, report);
        return;
      }

      sendJson(res, 404, errorBody('not-found', '接口不存在'));
    } catch {
      // 内部异常只返回固定文案，不泄漏堆栈、token 或内部错误信息。
      try {
        if (res.headersSent !== true) {
          sendJson(res, 500, errorBody('internal', INTERNAL_ERROR_MESSAGE));
        } else if (res.writableEnded !== true && typeof res.end === 'function') {
          res.end();
        }
      } catch {
        // 响应阶段再次失败时忽略，避免产生未处理的 Promise 拒绝。
      }
    }
  };
}

export function apply(ctx) {
  const service = createReleaseNotesService();
  let profile = null;
  try {
    profile = typeof ctx?.get === 'function' ? ctx.get('profileContext') : ctx?.profileContext;
  } catch {
    profile = null;
  }
  const profileDir = typeof profile?.dir === 'string' ? profile.dir : undefined;
  const preflight = createPreflightService({ profileDir });
  const handler = createHandler(service, { preflight });
  // register 直接返回 dispose 函数时，本来就会被 effect 回调原样返回。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler,
      }),
    'better-plugin-management: /api/dsh-better-plugin-management',
  );
}

export default { name, inject, apply };
