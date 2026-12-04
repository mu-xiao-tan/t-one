# 天王看板 · T-One

**服务器资源总览与日常维护。** 一处查看服务器、部署、关联域名及服务商信息，按需登记续费与线下维护。面向个人或单一组织；一个实例、一套台账，可多人按权限分工维护。主机 Agent 由目标主机主动接入，仅上报自身版本和心跳，不提供远程控制。

本仓库承接「资源簿 · InfraBook」的源码历史，以 `t-one` 作为应用和部署标识。旧实例不会被自动升级或覆盖；如需迁移，先新装天王看板，再使用[基础数据迁移](#数据备份与基础数据迁移)。

浏览器标签页显示「页面名 · 应用名」，默认应用名随中英文切换；`client.app.title` 中的自定义名称只覆盖后缀。

规划见[产品方向与路线](docs/product-roadmap.md)和[第一阶段：账号与设置](docs/phase-1-accounts-and-settings.md)；标志和主题见[视觉设计](docs/ui/design-system.md#品牌)。

本项目采用 [nocobase-app-starter v0.3.0](https://github.com/mu-xiao-tan/nocobase-app-starter/releases/tag/v0.3.0)（`032f5fd`），上游 NocoBase Default 基线仍为 `2.0.0-beta.6`。现有项目继续使用自己的本机配置、数据库和密钥。

从 [GitHub Releases](https://github.com/mu-xiao-tan/t-one/releases) 下载正式版。天王看板首个正式版为 `v2.1.0`，应用版本独立于上游模板版本。

生产部署见[部署手册](docs/deployment.md)：按环境选择安装器、独立 Node.js、Docker / Compose 或 NocoBase Studio，包含源码构建、反向代理、备份与升级恢复。

Linux 主机 Agent 的安装、配置、更新及验收边界见[主机 Agent 手册](docs/host-agent-delivery.md#linux-安装与运维)。Agent 与应用独立发布。

开箱提供登录、邀请与用户管理、角色与权限及[三层设置](.agents/rules/settings.md)：头像打开个人设置弹窗，顶栏齿轮进入应用设置，ROOT 才能进入独立的平台设置。默认关闭公开注册；管理员可以创建或邀请用户。未配置邮件时可使用平台生成的邀请链接。个人资料支持选择本地图片、弹窗裁剪并保存头像，无需配置文件存储。

后台标志、侧栏软件信息和登录页遵循[项目品牌规范](.agents/rules/shell.md#新项目品牌)。侧栏展开时，左下角版本块也提供应用设置齿轮。新增业务时保留官方账号与设置入口，业务角色只显式分配给指定用户。账号与设置的端到端验证见[验收步骤](#账号与设置验收)。

## 手工台账与续费提醒

五类台账支持搜索、分页、查看及编辑。主域名区分注册商与 DNS 服务商；域名部署关联主域名和服务器；Docker 关联服务器及已有部署，Compose 与命令仅作为资料保存，不会被执行。可在服务器详情登记线下维护记录，在主域名及服务器登记已完成的续费；续费不发起支付。

线下维护登记保留实际维护日期，须选择「成功」「失败」或「不确定」，登记人和登记时间由系统记录。服务器详情按实际维护日期从近到远分页显示；旧记录未记录的结果、登记人和时间不会自动补写。

服务商标志可上传本地 JPEG、PNG 或 WebP 图片并裁剪，也可继续使用 HTTPS 图片地址。裁剪稿随服务商记录保存，不启用文件插件，也不保留原图。

升级已有数据库前先备份。若需要回滚标志存储迁移，先备份已上传的缩略图并替换为 HTTPS 地址或移除；迁移会拒绝截断已上传的图片。

资料处理包含 Excel 模板、仅新增导入和按当前筛选导出。除服务商外，可勾选多条记录批量编辑或删除；服务商只支持单条编辑和删除。导出末列 `id` 是记录的系统标识，按文本保存；仅新增导入模板不包含该列。桌面点击可排序的表头即可在升序和降序之间切换；手机卡片保留排序入口。批量编辑字段默认不修改，可显式填写或清空；提交前核对记录数量。批量写入和导入不会覆盖冲突记录，也不会留下只写入一部分的结果。密码、访问令牌等凭据不得写入台账。

管理员在「应用设置 → 用户」按人分配台账查阅或维护角色；不自动授予台账访问权限。在「应用设置 → 到期提醒」分别配置服务器、主域名的提醒行。每行设置到期前、当天或到期后多少天、当地发送时刻及站内信／邮件渠道；两类共用时区和额外接收人，清空某类规则即不提醒该类。旧版统一规则会复制到两类，保留启停状态、接收人和历史记录。

规则默认关闭。启用后只提醒有权读取资源的负责人和指定人员；同一收件人、时刻、渠道的资源合并成一条摘要。错过多个提醒点时，只处理该资源最近到达的提醒，不补发全部旧规则。邮件正文按类型列出全部符合本次邮件规则的资源名称、到期日期和触发规则；邮件被供应商受理不等于收件人已收到。

「到期提醒 → 提醒规则」只列出已添加的额外接收人；未添加时只通知符合条件的负责人。「投递记录」单独查看到期提醒的渠道状态；ROOT 可展开「管理员排查」进入全系统通知投递日志，查询发送尝试和失败原因。站内信写明发送时纳入的资源数量，打开后可直接查看明细。邮件正文是提交时的授权快照；打开邮件中的链接查看最新明细、或在站内打开摘要时，会重新检查权限。

配置到期提醒邮件（无需启用「邮箱」插件）：

1. 在部署配置里设置 `app.publicOrigin`（或 `APP_PUBLIC_ORIGIN`），在 `mailers.inventory` 配置独立 SMTP 或 Resend 发件器。SMTP 密码通过 `MAILERS_INVENTORY_PASSWORD` 注入，Resend 使用 `MAILERS_INVENTORY_API_KEY`；不要把凭据写入仓库。邀请和密码找回使用独立的账号发件配置。
2. 在 `notification.channels.system-email` 中设置 `type: email`、`mailer: inventory`，以及 `notification.retry.maxAttempts: 1`。保留已有站内信渠道；参见 [`config.example.yml`](config.example.yml)。重载配置后，ROOT 可从「到期提醒 → 投递记录 → 管理员排查」打开系统通知投递日志，在通知中心的「渠道」中试发到自己已验证的邮箱。
3. 在需要的到期规则勾选「邮件」。收件人还须有已验证的邮箱、在「个人设置 → 通知」订阅到期提醒邮件，并具备对应资源的读取权限。

本功能不迁移旧数据库或配置，也不包含 Agent、自动监测、远程操作或 MCP。

## 数据备份与基础数据迁移

ROOT 在「应用设置 → 平台设置 → 数据备份」可一键导出 JSON；在目标天王看板实例选择该文件，再点「一键导入」。数据包上限 16 MiB。V3 保留五类台账的记录 ID 和已知创建时间、服务商标志、台账内部关联、服务器维护记录（含结果、登记时间及可公开的显示名称，不含登记账号 ID）、服务器和主域名的提醒开关，以及已保存的提醒时区、规则和渠道选择。V1/V2 文件仍可导入，未保存的创建时间及维护登记信息保留为缺失；V1 不含提醒配置。账号、角色权限、负责人、额外收件人、渠道凭据和投递历史不迁移。导入的全局提醒默认关闭；请在目标实例检查负责人、收件人和渠道后再启用。不会覆盖已有记录或提醒规则；遇到冲突或无效引用时整批不写入。建议导入空实例，并妥善保存含内部资源信息的数据包。

如果源文件没有保存过全局提醒规则，但包含已开启提醒的资源，请先关闭目标实例的到期提醒发送，再导入。

整实例备份使用 NocoBase 自带的归档命令，不使用网页 JSON。以下路径仅为示例，输出目录须已存在，建议选用应用存储之外的受保护目录。归档包含受管数据库（含账号和权限）及支持的本地 Drive 文件，不包含运行配置或主密钥；请将配置及原密钥单独安全备份。

```bash
pnpm nocobase backup create --output /secure/backups/t-one.tar.gz
pnpm nocobase backup inspect /secure/backups/t-one.tar.gz
pnpm nocobase backup verify /secure/backups/t-one.tar.gz
```

已部署环境将 `pnpm nocobase` 替换成 `node dist/cli/index.js`。灾难恢复需停服，使用兼容的版本和原配置；先用 `backup restore --help` 核对恢复前提，不能把整库恢复当作数据合并。

## Upgrade this application

Ask the application agent to upgrade NocoBase using the application-local [template upgrade Skill](.agents/skills/nocobase-app-upgrade/SKILL.md). This is the supported version-selection and three-way source reconciliation entry point. Before merging, read the selected target package’s `AGENTS.md`, this section and the upgrade Skill from its declared `@nocobase/app-skills` dependency, even if the application still has an older Skill. Fetch and inspect that guidance without first installing it.

Complete the target’s requirements in that same upgrade: reconcile dependencies, copied template and Registry sources, application-owned table/card consumers and translations while preserving business customizations, grants, records and executed migrations. For list feedback, follow the target Skill’s `references/list-feedback-upgrade.md`. Do not finish with only a version bump, dependency update or Skill sync. Missing targets, unresolved business conflicts or failed acceptance stop completion; confirm `defaultTemplateVersion` only after the checks pass. See the target Skill’s `references/versioned-upgrade-verification.md` for package integrity records and verification after publication.

## Default and Examples

底座不包含示例插件和业务样本数据。天王看板保留原生的用户、角色权限、工作流、计划任务、通知和个人设置；数据库浏览及插件诊断页面仍不开放。能力启停与入口见[能力开关规则](.agents/rules/capabilities.md)；通用示例请使用 `app-template-examples`。

Existing Default installations retain their data when example plugins are unregistered. If an installation already ran the article migration, retain its original migration sources as described in the [upgrade migration rules](.agents/skills/nocobase-app-upgrade/references/edge-cases.md#migrations) before upgrading. Do not erase migration history or delete existing data to make an upgrade start.

Business lists reuse the template's standard `DataTable` and companions from `#components/data-table`. The template declares the compatible TanStack Table v8 dependency and provides controlled server pagination/sorting; application agents should not generate an independent table engine. See the [table guide](.agents/skills/nocobase-app-development/references/frontend/references/table.md).

## Getting started

使用 Node.js 24+ 和项目 `package.json` 固定的 pnpm 版本。首次安装后初始化 SQLite，再配置管理员：

```bash
pnpm install --frozen-lockfile
pnpm nocobase config init --dialect sqlite
```

在生成的 `config.yml` 中设置独有的 `users.initialAdmin.password`（也可通过环境变量 `INITIAL_ADMIN_PASSWORD` 注入）；按需设置管理员用户名、邮箱及 `app.publicOrigin`。`config.yml`、数据库、存储和密钥均不得提交。设置好再执行：

```bash
pnpm nocobase config check
pnpm dev
```

`pnpm nocobase config init` writes `config.yml` from `config.example.yml`, keeping its comments and generating the first key of `secrets.keys`, which encrypts what the application stores as a secret and from which the sign-in and session keys are derived. It is only needed once; `pnpm dev` and `pnpm start` refuse to run until it has been. `pnpm nocobase config check` loads the configuration the way a start would, connects to any database other than SQLite, and reports what would stop the application from starting or quietly misbehave.

`pnpm dev` starts the API server and the Vite client together, picks free ports if the defaults are taken, and prints the URL to open. Use the printed URL rather than assuming a port.

### 账号与设置验收

仅在新建、可清理的本地实例中运行。将 `APP_URL` 指向上方 `Local:` 打印的地址，并通过环境变量提供初始化管理员的 `STARTER_TEST_ADMIN_USERNAME` 与 `STARTER_TEST_ADMIN_PASSWORD`，不要把口令写入 Git 或命令历史。

```bash
pnpm exec playwright install chromium
pnpm exec playwright test tests/playwright/starter-accounts.test.ts
pnpm exec playwright test tests/playwright/settings-tiers.test.ts
```

验收会创建测试用户与角色，验证不开放公开注册、邀请入驻、显式角色授予与撤销、个人资料保存与刷新、改密、停用及恢复，以及 ROOT、委托管理员、普通用户的设置入口和接口权限。不要将这些检查指向包含正式数据的实例。

### Develop against another backend

Set `PROXY_TARGET_URL` to the backend application's public URL, including its mount path but excluding `/api`:

```bash
# Example only: replace /main with the backend's actual public mount path.
PROXY_TARGET_URL=http://127.0.0.1:13000/main pnpm dev
```

**`/main` is the fallback, not a required or fixed path.** Local development reads `APP_BASE_PATH` from the command-line environment, then `.env.local`, then `.env`, falling back to `/main` when unset. The remote path comes from `PROXY_TARGET_URL`; it is not inferred from the local `APP_BASE_PATH`. Read the target application's actual public URL before constructing this value. If it is mounted at the origin root, use the origin URL without a mount path.

For example, these applications can use different paths:

```bash
APP_BASE_PATH=/local PROXY_TARGET_URL=http://127.0.0.1:13000/crm pnpm dev
# /local/api/users -> http://127.0.0.1:13000/crm/api/users
# /local/ws        -> ws://127.0.0.1:13000/crm/ws
```

This runs Vite with your local client source and proxies API and WebSocket requests to that application. It does not start a local backend, allocate its port, wait for its health endpoint, or watch server configuration/plugins. Existing `beforeDev` hooks still run to prepare client artifacts. Open the printed **Local** URL (the Vite port); **Backend** identifies the target.

The target can be another local project running `pnpm dev`, or an HTTP(S) deployment. Use its printed application URL, not its Vite URL. Local `APP_BASE_PATH` and the remote mount path may differ: local `/main/api/users` can map to remote `/crm/api/users`. Trailing slashes are accepted. Credentials, query strings, and fragments are not accepted in the target URL.

Requests use the remote backend's data and permissions, including writes. Only `<APP_BASE_PATH>/api` and `<APP_BASE_PATH>/ws` are proxied; application root callbacks and absolute URLs returned by the backend keep their original routing. Cookie domain/path scopes are adapted to the local application. HTTP and WebSocket requests whose Origin matches the local request's protocol and Host are forwarded with the target Origin, so browser authentication and realtime connections pass the backend's same-origin checks. Same-origin Referer URLs within the local app base are mapped to the target app base as well; requests without Origin keep it absent. Other origins and referers remain unchanged and subject to backend validation. HTTPS-only cookie requirements remain enforced, and authentication flows using explicit callback URLs still require appropriate callback configuration.

The variable can also be set in `.env` or `.env.local`; the command-line environment takes precedence. Restart `pnpm dev` after changing the target. Without this variable, development still starts both the local backend and Vite. Production builds ignore it.

Use `APP_SERVER_PORT` to choose the local application port in either development mode. With `PROXY_TARGET_URL` set, it selects Vite's preferred port (5173 when unset); without a proxy target, it selects the local backend's preferred port (13000 when unset), while Vite still starts from 5173. If the preferred port is occupied, development selects the next available port and prints the actual URL. The remote backend address is always taken from `PROXY_TARGET_URL`.

```bash
APP_SERVER_PORT=13399 PROXY_TARGET_URL=http://127.0.0.1:13000/main pnpm dev
# Local: http://127.0.0.1:13399/main/ when 13399 is available.
# Replace /main with the remote application's actual mount path.
```

### Review your configuration

`pnpm nocobase config init` wrote `config.yml` from `config.example.yml`, with a generated `secrets.keys` key filled in. It gets you running on SQLite; adjust it for your situation:

- **Database.** Default preinstalls the SQLite, PostgreSQL, MySQL, SQL Server and Oracle drivers in `devDependencies`. In a fresh application, `pnpm nocobase config init --dialect sqlite` selects SQLite and moves its driver to `dependencies` with its existing range. Choose `--dialect postgres` for PostgreSQL and set the connection with `pnpm nocobase config set`. Include the driver for each additional connection in `dependencies`. Run `pnpm nocobase config check --no-connect` for an offline check. A driver error lists the affected connections, the package to promote and the command to retry.
- **Change a value** with `pnpm nocobase config set key=value`, which keeps the comments and refuses a section the application does not know. Values that differ per machine — `APP_SERVER_PORT`, `APP_SERVER_HOST`, `APP_PUBLIC_ORIGIN` — are better set in the environment, which is applied over this file; `config set` says when an environment variable overrides what it wrote.
- **Where the application is served.** `APP_BASE_PATH` is the public mount path, `/main` by default, so the development URL looks like `http://127.0.0.1:13000/main/`. `APP_SERVER_PORT` and `APP_SERVER_HOST` change what the server binds to.
- **Anything a feature you enable requires** — mail delivery, IM webhooks, storage. Every section is already here, commented out where it is optional.

`config.yml` is gitignored because it holds your `secrets.keys`. Deploy it through your secret management rather than committing it.

Keep the key: what was encrypted under it cannot be read without it. To rotate it, put a new key first in `secrets.keys` with a higher version and keep the old one after it, run `pnpm nocobase secrets rotate` (`pnpm nocobase secrets status` shows what is left to reseal), then remove the old key. Changing the current key signs everyone out.

To run against a production build instead:

```bash
pnpm build
pnpm start
```

## Project structure

```text
client/                  Browser application
├── routes.ts            Your page routes
├── pages/               Your page components
├── components/          Your components
│   └── ui/              shadcn/ui primitives
├── layouts/             App layout
│   └── components/      Layout containers, navigation, branding and account controls
├── routing/             Route rendering, access checks, loading and error UI
├── locales/             Your translated strings
├── theme/               App-wide theme and light/dark selector
├── extensions/          Application-owned copies of plugin-published UI
├── plugins.ts           Which plugins the browser loads
├── react-providers.ts   Your React context providers
├── service-provider.ts  Your client startup logic
└── runtime.ts           Composition root tying the above together

server/                  API server
├── routes/              Your HTTP endpoints
├── providers/           Your services and their lifecycle
├── config/              Application configuration composition
├── plugins.ts           Which plugins the server loads
├── app.ts               Application assembly
├── runtime.ts           Composition root
├── standalone.ts        Node entry point
└── embedded.ts          Entry point when a host process mounts it

cli/                     Command line
├── plugins.ts           Which plugins contribute commands and build and dev hooks
└── commands/            Your own commands, under the app topic (created when needed)

database/
└── main/
    ├── migrations/      Your schema history (initially empty)
    └── seeds/           Your required initial data (initially empty)

tests/                   Unit and integration tests, run by Vitest
└── playwright/          Browser tests against a running application, run by Playwright
config.yml              Your configuration, written by pnpm nocobase config init; gitignored
config.example.yml       Documented configuration template
```

The three files named `runtime.ts`, `plugins.ts`, and `routes.ts` are composition roots: they list what the application is made of. Reading them tells you what is loaded and in what order.

## Scripts

`pnpm dev`, `pnpm build` and `pnpm start` are the application's scripts. Everything else is `pnpm nocobase <topic> <command>`, which pnpm resolves to the application's CLI without a script; `pnpm nocobase --help` lists them all.

### Everyday development

| Script             | What it does                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Start the API server and client with hot reload                                                                                 |
| `pnpm build`       | Build the client and server into `dist/`                                                                                        |
| `pnpm start`       | Run the built server; requires `pnpm build` first                                                                               |
| `pnpm build --tar` | Build, then pack `dist/`, `config.example.yml` and the `Dockerfile` with its `.dockerignore` into `storage/exports/dist.tar.gz` |

### Database

| Command                              | What it does                                                                                                                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm nocobase db apply`             | Apply pending migrations from your `database/main/migrations/` and from every registered plugin, then pending seeds from `database/main/seeds/` and from those plugins                              |
| `pnpm nocobase db reset`             | Destructive: drop every managed schema object, then rerun all migrations and seeds from empty; asks first, and needs `--force` in CI                                                                |
| `pnpm nocobase db repair`            | Realign recorded migration and seed checksums with the current sources; `--dry-run` reports without writing                                                                                         |
| `pnpm nocobase collections generate` | Write `collection.json`, `metadata.json` and `schema.json` for every Collection under `database/<connection>/collections/`, plus a `_manifest.json`; `--check` fails when the files are out of date |

Migrations and seeds also run automatically on startup while `database.connections.main.migrations.autoRun` is `true` in `config.yml`. Run `pnpm nocobase db apply` explicitly when you want to apply a change without restarting. Both halves run only what is pending, so running it on an already-migrated database applies seeds alone.

Database tasks support `--connection <name>` and `--all`; no argument targets `database.default`. Per-connection source and upgrade rules are documented in [migrations and seeds](.agents/skills/nocobase-app-development/references/migrations.md).

### Checks

| Script               | What it does                                                 |
| -------------------- | ------------------------------------------------------------ |
| `pnpm test`          | Run the test suite once                                      |
| `pnpm test:watch`    | Re-run tests as files change                                 |
| `pnpm test:coverage` | Run tests and write a coverage report                        |
| `pnpm typecheck`     | Typecheck the client, tooling, and server                    |
| `pnpm lint`          | Report lint problems                                         |
| `pnpm fix`           | Fix lint problems, then format                               |
| `pnpm check`         | Everything above plus a build; what to run before committing |

`pnpm nocobase locales check` reports a language declared in `client/locales/` but not `server/locales/`, or the reverse, and exits nonzero until the lists align. The browser builds its language picker from the client list, so a client-only language still works in the interface; server messages fall back to English and the language control explains that fallback. Add the matching server locale when server-produced text should use the same language.

### Plugins

基础能力默认可见，可选能力按项目启用。当前保留账号、权限、个人设置、插件诊断和工作流定义／执行；启用 AI、业务邮箱、通知、调度等能力前，按[能力开关规则](.agents/rules/capabilities.md)恢复对应插件与配置。业务邮箱与账号邮件是两套独立能力。

Plugins add features to your application. Let these commands edit `package.json`, `client/plugins.ts`, and `server/plugins.ts` for you rather than editing those files by hand.

Preinstalled plugins belong in devDependencies and provide Skills. Run `pnpm nocobase plugin register <name>` to enable one. Run `plugin unregister <name>` to retain it for development or `plugin remove <name>` to uninstall it together with its synchronized Skills.

| Command                                | What it does                                                |
| -------------------------------------- | ----------------------------------------------------------- |
| `pnpm nocobase plugin register <name>` | Install a plugin and wire it into the client and server     |
| `pnpm nocobase plugin remove <name>`   | Remove a plugin and its wiring                              |
| `pnpm nocobase plugin update [name]`   | Upgrade one or all registered plugins and re-sync skills    |
| `pnpm nocobase plugin inspect <name>`  | Report a plugin's registration state; read-only             |
| `pnpm nocobase package remove <name>`  | Remove a direct NocoBase package and its synchronized Skill |
| `pnpm nocobase skills sync`            | Sync direct NocoBase package Skills into `.agents/skills/`  |

`pnpm install` automatically runs `pnpm nocobase skills sync` through the application's `postinstall` hook. Run `pnpm nocobase skills sync` manually when install scripts were disabled or Skills need refreshing.

Use a full package name, as with `plugin register` and `plugin remove`; short names such as `authentication` also work. The optional name is a positional argument, not `--plugin`.

```bash
pnpm nocobase plugin update @nocobase/app-plugin-authentication  # Update one registered plugin
pnpm nocobase plugin update authentication                      # Equivalent short name
pnpm nocobase plugin update                                     # Update all registered plugins
pnpm nocobase plugin update @nocobase/app-plugin-authentication --dry-run  # Preview only
```

With no arguments, the command updates every plugin registered in `client/plugins.ts`, `server/plugins.ts` or `cli/plugins.ts`. To update a preinstalled plugin in `devDependencies`, pass its name explicitly. The command uses the application's package manager. With pnpm, it follows the declared version ranges. After a successful update, the application synchronizes its agent Skills.

Ordering in `client/plugins.ts` and `server/plugins.ts` is contribution order, and a plugin is enabled by appearing in the array. Reorder entries or pass a plugin its options by hand; leave adding and removing entries to the commands.

### Removing a NocoBase package

Before removing a direct `@nocobase/*` dependency, search the application's imports, plugin registrations, routes, services, configuration keys, tests, and build scripts for references to it. Migrate or remove those references first. The removal command updates package metadata and synchronized Skills; it does not rewrite application source or configuration and cannot decide whether the capability is still required.

```bash
pnpm nocobase package remove @nocobase/example
pnpm nocobase package remove @nocobase/example --dry-run
pnpm nocobase package remove @nocobase/example --json
```

For an ordinary package, the command uses the application's package manager to remove the dependency and update both `package.json` and the lockfile, then removes only the Skill directories recorded as owned by that package. For an `@nocobase/app-plugin-*` package, it reuses the `plugin remove` steps so Client, Server, and CLI registrations are removed together with the dependency and its Skills. Use `pnpm nocobase plugin unregister <name>` to keep the package and its Skills available for development.

After an interrupted or manual removal, make sure the manifest no longer declares the package and run a full `pnpm nocobase skills sync` to reconcile stale package-owned output. Passing a package already absent from the manifest to `package remove` can clean its recorded historical Skill ownership without uninstalling any other package.

### Diagnostics

| Command                       | What it does                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------- |
| `pnpm nocobase dist retarget` | Replace native binaries with the target platform's; part of `pnpm build`                    |
| `pnpm nocobase dist check`    | Check that everything your server and CLI import reaches a deployment; part of `pnpm build` |

#### Deploying to a different machine

`pnpm build` produces `dist/`, which is the whole deployment: copy it to a server and run it. The build already ran `pnpm install --prod` inside `dist/`, so the tree ships with its `node_modules` and needs no install step on the server. It also keeps its own `package.json`, so `pnpm install --prod` run inside `dist/` on the server reinstalls exactly the same set: useful when `node_modules` was left out of a copy, never required after a normal build.

Client packages are not among them. Plugins declare what their browser code needs as peer dependencies, so your application installs one shared copy for its Vite build, while `dist/` opts out of peer installation entirely — `lucide-react`, `@base-ui/react` and the rest never reach a server that has no browser in it.

**The build targets the machine you run it on**, so `pnpm build && pnpm start` works. Deploying elsewhere means saying where:

```bash
pnpm build --help                                 # all build options
pnpm build                                        # this machine
pnpm build --target linux-x64                     # most Linux servers
pnpm build --target linux-arm64                   # ARM servers, Graviton
pnpm build --target linux-x64-musl                # Alpine, and most slim container images
pnpm build --target linux-x64 --node-version 24   # explicitly target Node 24
```

A `.node` binary is compiled for one platform, architecture, C library, and Node version at once, so a build made on a Mac installs binaries a Linux server cannot load. `--target` sets platform, architecture, and C library together, because they are chosen together: `linux-x64` and `linux-x64-musl` are different binaries, and Alpine needs the musl one. If you are unsure, `ldd --version` on the server prints `musl` for musl and `GNU libc` otherwise.

`--node-version` takes the major version your server runs, separately, because the same Linux host may run any of several. The binary retargeter knows ABI mappings for 20, 22, 24, and 26; the application itself requires Node >=24.

`pnpm build --help` (or `-h`) lists build options and exits without loading build dependencies, running hooks, or modifying `dist/`. Every successful build records `nocobase.buildTarget` in `dist/package.json`, including builds with no native modules: `platform`, `arch`, `libc`, `nodeMajor`, and `nodeAbi`. Use `libc` only for Linux; its value on other platforms is a compatibility placeholder. Deployment checks should compare these fields with the host runtime and also respect `engines.node`. With `--target current` (the default), the Node version and ABI come from the running process; an explicit platform target defaults to Node 24 unless `--node-version` is supplied.

For example, `pnpm build --target linux-x64 --node-version 24` produces:

```json
{
  "nocobase": {
    "buildTarget": {
      "platform": "linux",
      "arch": "x64",
      "libc": "glibc",
      "nodeMajor": 24,
      "nodeAbi": 137
    }
  }
}
```

`nodeMajor` describes the target runtime, not the Node version used to run the build. No target patch version is implied. These fields provide platform and Node ABI checks for deployment; they do not describe system libraries, CPU instruction requirements, or other runtime prerequisites.

If your application has no native modules — `pg`, `mysql2`, and `tedious` are all plain JavaScript — no platform-specific binaries need retargeting. The build still records the selected target, and the deployment runtime must satisfy `engines.node`.

#### Serving static assets from a CDN

Set `CDN_BASE_URL` when building to use a CDN for Vite-generated asset URLs:

```bash
CDN_BASE_URL=https://cdn.example.com/my-app/v1/ pnpm build
```

Use a full HTTPS URL ending in `/`. The build reads the process environment first, then `.env.local`, then `.env`. Unset, empty or whitespace-only values keep the default relative base (`./`). Development ignores this variable. This is a build parameter, not a `config.yml` option or a runtime variable listed by `pnpm nocobase config variables` or `dist/variables.json`; changing it requires rebuilding.

Upload the static files in `dist/client/` to the configured CDN prefix, preserving their paths. For example, `dist/client/assets/index-abc.js` must be available at `https://cdn.example.com/my-app/v1/assets/index-abc.js`. Configure the CDN to allow cross-origin module and font requests from the application origin. A release-specific prefix keeps different builds separate; retain assets needed by clients still running an older release.

Keep the complete `dist/client/` tree on the application server, and serve the application's HTML through it so runtime configuration is injected. The CDN setting changes Vite-processed HTML, JavaScript and CSS resource URLs, and static files addressed with `resolveAssetUrl`, including this template's logos:

```tsx
import { resolveAssetUrl } from '@nocobase/app-client';

<img src={resolveAssetUrl('/assets/logo-mark.svg')} alt='T-One' />;
```

Pass the file's path relative to `dist/client/`, with or without a leading slash. `resolveAssetUrl` reads `import.meta.env.BASE_URL`, which Vite replaces with the configured `base` during the application build; the browser does not read `CDN_BASE_URL` from the server environment. With an absolute HTTP(S) CDN base it returns the CDN URL, otherwise it falls back to `resolveAppUrl` and the runtime `APP_BASE_PATH`. Already resolved URLs are preserved. Use `resolveAppUrl` for API URLs, page links and runtime-generated resources; the CDN must actually contain a file before it can be served there.

#### Packing the build

`pnpm build --tar` writes `storage/exports/dist.tar.gz`, the artifact `@nocobase/app-installer` installs on a server.

The archive has two levels: `config.example.yml`, `dist/` and, when the application has them, the `Dockerfile` and `Dockerfile.dockerignore` sit at the root, and the build is inside `dist/`. A server builds the image from the extracted archive alone with `docker build --build-arg DIST=prebuilt .`. What `dist/` holds varies with the application; this is the shape:

```text
dist.tar.gz
├── Dockerfile
├── Dockerfile.dockerignore
├── config.example.yml
└── dist/
    ├── cli/
    ├── client/
    ├── node_modules/
    ├── server/
    ├── package.json
    └── pnpm-workspace.yaml
```

Combine it with `--target` when the archive is for another machine:

```bash
pnpm build --target linux-x64 --tar
```

#### 用 npm 安装部署命令

Linux 单机优先使用发布的 `.tgz` 安装 `t-one` 部署命令。首装、PM2 运维、升级，以及从源码自制安装包的步骤，统一见[部署手册：应用安装器](docs/deployment.md#一应用安装器)和[从源码构建](docs/deployment.md#六从源码构建)。

#### Building a Docker image

For a source build using a CDN, pass its URL as a build argument:

```bash
docker build --build-arg CDN_BASE_URL=https://cdn.example.com/my-app/v1/ -t my-app .
```

With `DIST=prebuilt`, set `CDN_BASE_URL` on the earlier `pnpm build` command instead: the image packages the existing client files unchanged. Setting `CDN_BASE_URL` on a prebuilt image build or with `docker run -e` cannot change their compiled URLs. The source build does not read the host's `.env`; use the build argument.

`Dockerfile` builds this application from its sources into a production image. From the project root:

```bash
docker build -t my-app .
```

The build runs `pnpm build` inside the container, and the image holds only `dist/` and `config.example.yml`. `Dockerfile.dockerignore` keeps `config.yml`, `.env`, `storage/`, and `node_modules` out of the build context; keep the two files together. Settings in `.env` do not reach the image, so pass them to the container as environment variables.

The client is not tied to a mount path, so choose it when starting the container, `-e APP_BASE_PATH=/crm`; the image defaults to `/main`. The build runs on the builder's own architecture and cross-targets native modules, so `docker buildx build --platform linux/amd64,linux/arm64` compiles nothing under emulation.

To package a `dist/` you have already built instead, build it for the image's platform and pass `DIST=prebuilt`. Nothing is installed or compiled in the image, and it works in any directory that holds the build:

```bash
pnpm build --target linux-x64
docker build --platform linux/amd64 --build-arg DIST=prebuilt -t my-app .
```

`--target` and `--platform` must name the same architecture: Docker otherwise builds for the machine it runs on, which on Apple silicon is `linux/arm64`. The image build fails unless `dist/` was built for `linux` with glibc, the image's architecture, and Node 24, and unless it records `nocobase.relocatable`, which an `@nocobase/app-cli` from before relocatable builds does not. `dist/.env`, which `pnpm build` fills from your local `.env` files, is never copied in. One `dist/` covers one architecture, so a multi-platform image has to be built from source.

Run it with the configuration and data mounted, never copied in:

```bash
docker run -d --init -p 13000:13000 \
  -v ./config.yml:/app/config.yml:ro \
  -v ./storage:/app/storage \
  my-app
```

The image runs as the `node` user without pnpm, so `storage/` must be writable by UID 1000, and application commands run through `node dist/cli/index.js`, as in `docker run --rm -v ./config.yml:/app/config.yml:ro my-app node dist/cli/index.js config check`.

#### Adding a dependency

Where a package goes depends on which half of your application imports it.

| Imported from                     | Declare it in     |
| --------------------------------- | ----------------- |
| `server/`, `database/`, or `cli/` | `dependencies`    |
| `client/`, build tooling, tests   | `devDependencies` |

`dist/package.json` is generated from `dependencies` and is what a server installs, so a package in `devDependencies` is missing there however well it works locally. Client packages need nothing at runtime — Vite resolves and inlines them into `dist/client` while building.

Plugins' browser packages need nothing from you: a plugin declares those as peer dependencies, so installing the plugin brings one shared copy into your application, and `dist/` never installs them.

`pnpm build` verifies the server half and fails the build if something is missing, naming the package. One case it cannot check is an import whose name is assembled while the program runs:

```ts
await import(`${name}/index.js`);
```

Nothing can tell in advance which package that names, so declare it in `dependencies` when you write the code.

#### When the build or the deployment goes wrong

**`Cannot find module` on the server, but it runs locally.** The package is in `devDependencies`, which `dist/package.json` is not generated from. Move it to `dependencies` and rebuild.

**A browser package fails to resolve while building your application.** A plugin declares it as a peer dependency and something has to provide it. Add it to your `devDependencies`.

**`Error loading shared library`, `invalid ELF header`, or a bare reference to a `.node` file at startup.** The binary does not match the server. Compare what the build targeted against the server:

```bash
node -e "console.log(require('./dist/package.json').nocobase.buildTarget)"
node -p "process.platform + '-' + process.arch"   # on the server
node -p "process.versions.modules"                # on the server: the ABI
```

Rebuild with a matching `--target` and `--node-version`. ABI 115 is Node 20, 127 is Node 22, 137 is Node 24, 147 is Node 26.

**`no prebuilt binary for <target>` during the build.** The package publishes no build for that combination. Check whether the version you depend on supports the target, and whether a musl build exists if you asked for one — musl coverage is thinner than glibc.

## Configuration

`server/config/` and `client/config/` contain editable TypeScript defaults. `config.yml` holds environment-specific overrides, written by `pnpm nocobase config init` and yours to edit from there. It is gitignored because it carries your `secrets.keys`; deploy it through your secret management rather than committing it. It is generated from `config.example.yml`, which is kept beside it as the reference for every option.

Two settings decide where the application is reachable:

- `APP_BASE_PATH` is the public path the application is mounted at, `/main` by default. The browser API base URL is derived from it as `<APP_BASE_PATH>/api`.
- `APP_PUBLIC_ORIGIN` is the external origin used to build callback and redirect URLs. Set it in production. It must not repeat the base path — the runtime joins the two.

An environment variable a section declares takes precedence over the file, and the file over the code defaults. `pnpm nocobase config env` lists the variables and whether each is set; `pnpm nocobase config variables` describes each one — what it sets, whether it is a secret, whether a deployment must supply it — and `pnpm build` writes that description to `dist/variables.json`. `DB_*` set the main database connection, `INITIAL_ADMIN_USERNAME`, `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` the first administrator, and `APP_SAMPLE_DATA=true` loads sample data that has yet to run, including samples previously skipped. `${NAME}` in `config.yml` is not expanded.

## Testing

Tests live in `tests/`, never beside the source they cover. Group tests by the source they cover: `tests/client/` for pages, components and client logic; `tests/server/` for services and routes; `tests/database/` for migrations and seeds; `tests/cli/` for application commands; and `tests/project/` for package configuration and build artifacts. Create optional directories with their first test. Vitest projects select jsdom for client tests and Node for the other groups, so no per-file environment override is needed. Both projects run files sequentially because client integration tests also provision databases; client setup files apply only to the client project. Keep shared helpers and data in `tests/helpers/` and `tests/fixtures/`, without test files. Browser tests belong in `tests/playwright/`, which Vitest skips. Playwright does not start the application: start it first (`pnpm dev`, or `pnpm build` and then the built application), then run `pnpm test:e2e`; each test reads the application URL, including its base path, from `APP_URL`. Tests that only need a real server, real authentication, or a real database run under Vitest with `createAppTest()` from `@nocobase/app-testing/server`.

Application tests use the `/server`, `/client` and `/cli` entries of `@nocobase/app-testing`. Start page tests from `tests/client/page-harness.test.tsx`: it uses `renderWithApp()` with real application hooks, strict translations, permission checks and a test toaster. Prefer an actual test server for application requests. Use `answerApi()` for cases that require controlled protocol responses, and replace an external service through `services` only when the real boundary cannot be exercised, without also registering its owning plugin. The template's Vitest configuration includes client plugins in custom package scopes so their contexts and service tokens remain shared. See `.agents/skills/nocobase-app-development/references/testing.md` for fixture ownership and complete server, migration and CLI examples.

For authentication, permissions and persisted page behavior, use `tests/helpers/authenticated-client.tsx`. It starts the real application on isolated databases, signs in through its API, and forwards requests with a cookie jar to the in-process server. `tests/setup/application-environment.ts` keeps the DOM in jsdom and loads server dependencies through Vite's server environment so Node workers are not rewritten as browser workers. Prefer real components, hooks and services; inject a transport failure or delay only when the scenario requires it. Verify the final UI and server state after retries and permission reloads, not just that a request was called.

## API documentation

The application documents every `/api` endpoint it serves — its own routes, every registered plugin's, the data endpoints and Better Auth's sign-in endpoints — in an OpenAPI 3.1 document:

- Swagger UI: `<origin><APP_BASE_PATH>/api/swagger/docs`, such as `http://127.0.0.1:13000/main/api/swagger/docs`
- JSON: `<origin><APP_BASE_PATH>/api/swagger`

Open the Swagger UI in a browser where you are signed in. T-One does not enable API key authentication by default, so unauthenticated requests to the document return `401`. On an installation that explicitly enables API keys, an authorized key can also be sent in the `x-api-key` header.

## Working with an AI agent

`AGENTS.md` describes how to build features here, and `.agents/skills/` contains package-owned guidance generated by `pnpm nocobase skills sync`. Learn available endpoints from the signed-in API document above. Keep application-specific rules in the repository because synchronization replaces package-owned Skill directories.

## License

MIT

## Runtime paths and application creation

`runtime.paths`, configuration context `paths`, and `app.paths` share one resolved `AppPaths` object. Use `paths.storage('...')`, `paths.database('...')`, or the corresponding directory fields. `AppPathOptions` is input only; application path policies run before the final object is created and configuration is loaded. Standalone entries declare the deployment root in `server/runtime.ts` so the server and CLI share persistent storage outside the compiled code directory. That storage is `storage/` under the deployment root unless `APP_STORAGE_DIR` names another directory, absolute or relative to the deployment root; set it when the deployment root itself is replaced on every release, as an installer that keeps one directory per release does.

`server/app.ts` calls `createAppFromRuntime(runtime)` to transfer configuration, paths, mode and Host logging policy and bind `runtime.app`. Keep Provider, middleware and route registration explicit and ordered; `startApplicationInScope` owns startup and shutdown binding.

## Strict startup verification

Set `NOCOBASE_STRICT_STARTUP=true` when running `pnpm dev` or `pnpm start` in automated verification. Startup failures, including job import failures, exit nonzero after resource cleanup. Strict dev runs the server without watch mode so a failed server cannot remain hidden behind a watcher; restart the command after server or configuration changes. Client HMR remains available. Omit the variable or set it to `false` for normal development with server hot reload. Request errors and individual job execution failures do not terminate the application.

## Internal workspace packages

The application can also be the root of a pnpm workspace, with internal packages under `packages/*` and the existing `client/`, `server/` and `database/` directories unchanged. New projects receive this workspace pattern automatically. Internal packages use `workspace:*` dependencies and may remain private. Run installation, development and deployment builds from the application root; `pnpm check` includes the internal packages' own checks. See [internal packages](.agents/rules/workspace.md) for configuration and development conventions.

### Registration feedback

Password registration signs in new accounts by default (`auth.emailAndPassword.autoSignIn: true` in `server/config/auth.ts` and `config.example.yml`). An existing email returns an explicit error, exposing whether that email is registered. For enumeration protection, explicitly set `autoSignIn: false` and configure email verification with a sender or `onExistingUserSignUp` to notify the email owner. Existing explicit overrides remain effective; no configuration migration is performed. The authentication plugin warns at startup about registration with auto sign-in disabled and neither verification nor an existing-user notification.

The registration page treats `usePasswordRegistration().isSuccess` as request acceptance only. A refreshed session navigates signed-in users into the application. Visitors who remain signed out see neutral sign-in and recovery guidance, without an account-creation or email-delivery promise. Applications customizing this page must keep that distinction.

## Existing installations of the distributed plugin

If the application still declares `@nocobase/app-plugin-distributed`, remove it with `pnpm nocobase plugin remove @nocobase/app-plugin-distributed` to clean up its registration, dependency and synchronized Skill. The plugin owns no tables; shared backend configuration belongs to the application. To keep the readiness page, first confirm access to the Pro replacement, then register `@nocobase/app-plugin-cluster-readiness` in the same update and change any custom imports or route overrides to use the new package name. The settings URL, status API and existing page grant carry over.
