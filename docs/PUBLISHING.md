# 发布指引

代码与工作流已经就绪，仓库不会自动替你创建远程仓库、登录 npm 或执行公开发布。下面步骤由维护者亲自执行。

## 发布前检查

在仓库根目录运行：

```powershell
npm run check
npm test
npm pack --dry-run
```

确认 `package.json` 中的 `version`、`name`、`repository`、`homepage`、`bugs` 和作者信息正确。正式仓库地址是 `https://github.com/sleeepingbeee/dsh-better-plugin-management`；如果仓库改名或迁移，请同步修改 `package.json` 以及 README、工作流中的相关链接。

`npm pack --dry-run` 的包内容应只包含 `lib/`、`locale/`、`docs/`、图标、Cordis patch、两份 README、CHANGELOG、LICENSE 和 package.json；完整仓库还包含 `test/` 与 `.github/workflows/`。不要提交 `.tgz`、`node_modules`、日志或本地缓存。

## 创建 GitHub 仓库

1. 在 GitHub 上创建空仓库 `sleeepingbeee/dsh-better-plugin-management`，默认分支 `main`，不要添加额外的初始 commit。
2. 在本仓库目录确认远端后推送：

```powershell
git init -b main
git add .
git commit -m "feat: add batch plugin update for DSH"
git remote add origin https://github.com/sleeepingbeee/dsh-better-plugin-management.git
git push -u origin main
```

3. 在仓库的 Actions 页面确认 CI 已通过。

## 首次发布到 npm

工作流使用 npm Trusted Publishing（OIDC），不需要也不保存长期 npm token。首次发布前包名尚未创建，因此先在本机登录 npm 并手工发布一次；后续版本由 GitHub Actions 发布。

```powershell
npm login
npm whoami
npm view dsh-better-plugin-management version   # 未发布时应返回 404；若已被占用请更换包名
npm publish --access public
```

发布前确认 `package.json` 的 `version` 与 [CHANGELOG](../CHANGELOG.md) 对应，且 `npm pack --dry-run` 内容正确。npm 会在发布前自动执行 `prepack` 检查与测试。

### 配置 Trusted Publisher

打开 npmjs.com 上该包的 **Settings → Trusted publishing**（或账户级 Trusted Publishers），添加 GitHub Actions：

- 仓库：`sleeepingbeee/dsh-better-plugin-management`
- 工作流文件名：`publish.yml`
- 环境名：留空（工作流没有使用 environment）

2026-09-03 之后新建的 npm Trusted Publisher 默认只允许 `npm stage publish`（暂存发布）。本项目的发布工作流直接执行 `npm publish`，所以请在配置时展开 **Allowed actions** 并勾选允许 `npm publish`；也可以用 npm CLI（需较新版本）执行：

```powershell
npm trust github dsh-better-plugin-management --file publish.yml --allow-publish
```

命令行配置需要 npm@11.15.0 或更新版本，并要求 npm 账号已开启双因素认证；`npm trust` 的参数可能随版本变化，如提示未知选项，请以 `npm trust --help` 和 npm 官方文档为准，或优先在网页 **Settings → Trusted publishing → Allowed actions** 中勾选。

新添加的 Trusted Publisher 需在 2 天内成功发布一次，否则配置可能过期需要重建。

工作流在 `v*` 标签上运行，使用 `id-token: write` 权限，不需要 `NPM_TOKEN` secret，也不要添加长期 token。
推送标签前请确认标签与 `package.json` 的版本一致（例如版本 `0.1.1` 对应标签 `v0.1.1`）；工作流会在测试前校验，不一致会直接失败。

### 发布后续版本

先修改 `package.json` 的版本并更新 `CHANGELOG.md`，提交并通过 CI，然后创建并推送标签：

```powershell
npm version patch --no-git-tag-version
git add package.json package-lock.json CHANGELOG.md
git commit -m "release: v0.1.1"
git tag v0.1.1
git push origin main --follow-tags
```

推送标签后，GitHub Actions 的 **Publish to npm** 工作流会安装、测试并发布；在 npm 包页面和 Actions 日志中确认发布成功。发布后到 DSH 插件市场检查展示信息，也可以按 `dsh-plugin-market-submit` 的流程提交到 dshmarket 社区目录（非必需）。

## 验证已发布包

```powershell
npm view dsh-better-plugin-management version dist.tarball
npm pack dsh-better-plugin-management@latest
```

然后在 DSH：插件 → + 添加插件 → 从本地 `.tgz` 或市场中安装，按 README 的步骤验证按钮、弹窗、更新说明与批量更新。
