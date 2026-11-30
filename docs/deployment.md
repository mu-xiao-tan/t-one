# 天王看板部署手册

本文以 [天王看板 v2.1.0](https://github.com/mu-xiao-tan/t-one/releases/tag/v2.1.0) 为例。天王看板是独立的 NocoBase 3 应用；发布包不含数据库、上传文件、运行配置或密钥。旧资源簿实例须另建天王看板实例并通过基础数据 JSON 迁移，不使用旧目录原地升级。

## 选择部署方式

| 方式                                          | 适用场景                                                                     | 部署目标需要什么                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [应用安装器](#一应用安装器)                   | 普通 Linux 服务器，优先选择；由 PM2 管理启停，安装器处理升级和 SQLite 备份   | Node.js 24、npm、PM2；安装工具依赖时需访问 npm Registry                  |
| [NocoBase 通用安装器](#二nocobase-通用安装器) | 已有通用安装流程，或需要从本机通过 SSH 投递到目标服务器                      | Node.js 24、PM2；SSH 方式还需目标机有 `tar`，不需要目标机访问 Registry   |
| [独立 Node.js](#三独立-nodejs)                | 自行管理 systemd、备份和发布切换，或在离线服务器直接运行                     | Node.js 24、`tar`；不需要源码、pnpm 或 Registry                          |
| [Docker / Compose](#四docker--compose)        | 运维环境以镜像和容器为交付单元                                               | Docker、BuildKit，使用 Compose 时还需 Compose v2；运行端不用安装 Node.js |
| [NocoBase Studio](#五nocobase-studio)         | 已有兼容的 NocoBase 3 Studio，交给它管理应用环境、版本和审批                 | Studio 的目标环境和部署权限；按环境提供归档或镜像                        |
| [从源码构建](#六从源码构建)                   | 目标不是发布包的平台，需自建镜像、配置其他数据库，或希望在构建机生成正式产物 | Git、Node.js 24、项目锁定的 pnpm；构建后可选择前述运行方式               |

官方发布包为 **Linux x64、glibc、Node.js 24、SQLite**；安装器首装按下文步骤在隔离 SQLite 实例验证。其他路径按目标环境完成本文的验收，不视为已经在该环境运行过。ARM64、Alpine（musl）等不能复用此预编译包。当前没有官方容器镜像或 npm Registry 应用包；不要用 `docker pull t-one`、`npm install -g t-one-installer` 或 `app-installer --app t-one` 代替本文步骤。`pnpm dev` 只用于开发，不用于生产。

## 部署前准备

- 准备专用、非 root 的运行账号。安装器示例中的 `/srv/t-one` 是新建的空目录，需由该账号管理；若路径已运行其他应用，不要覆盖。为归档解压、保留上一版本和备份预留磁盘空间。
- 确定公网源站与挂载路径。以下统一用 `https://t-one.example.com`、`/main` 和本机 `127.0.0.1:13000`。公网地址是 `https://t-one.example.com/main/`；挂到域名根时改用 `/`，代理和探活 URL 同步去掉 `/main`。公网源站只填协议、主机、必要时加端口，不含 `/main`。
- 默认一实例、一套台账、一个应用进程。不要用 PM2 cluster、Compose `--scale` 或多个 Pod 共用同一个 SQLite 文件；默认本地任务、队列和实时适配器也不支持靠增加副本提供高可用。
- 下载所选包及 [SHA256SUMS](https://github.com/mu-xiao-tan/t-one/releases/download/v2.1.0/SHA256SUMS)。[安装器 `.tgz`](https://github.com/mu-xiao-tan/t-one/releases/download/v2.1.0/t-one-installer-2.1.0-linux-x64.tgz) 给 npm；[独立部署归档 `.tar.gz`](https://github.com/mu-xiao-tan/t-one/releases/download/v2.1.0/t-one-2.1.0-linux-x64.tar.gz) 解压后是 `dist/`、`config.example.yml`、`Dockerfile` 与 `Dockerfile.dockerignore`，给通用安装器、独立运行、Docker 或接受归档的 Studio 环境。不要把 `.tgz` 当成独立部署归档上传。

在下载目录检查所用资产。下方默认校验安装器，若使用独立归档则按注释替换文件名。macOS 将 `sha256sum -c -` 换为 `shasum -a 256 -c -`。

```bash
asset=t-one-installer-2.1.0-linux-x64.tgz
# 使用独立部署归档时改为 asset=t-one-2.1.0-linux-x64.tar.gz
awk -v file="$asset" '$2 == file { print; found=1 } END { if (!found) exit 1 }' SHA256SUMS | sha256sum -c -
```

### 配置和持久化

| 配置                                      | 用途                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `APP_CONFIG_FILE`                         | 绝对路径指向 `config.yml`；启动、迁移、备份和恢复均使用同一份配置。安装器负责写入 `app.env`。                                |
| `APP_STORAGE_DIR`                         | 持久化目录。SQLite 默认在该目录的 `database.sqlite`；安装器用安装根的 `storage/`，Docker 用 `/app/storage`。                 |
| `APP_PUBLIC_ORIGIN` 或 `app.publicOrigin` | 浏览器访问的源站，用于登录安全检查及回调、邀请等链接。                                                                       |
| `APP_BASE_PATH`                           | 公网挂载点；默认 `/main`。与代理转发的 URI 一致。                                                                            |
| `APP_SERVER_HOST`、`APP_SERVER_PORT`      | 实际监听地址与端口，独立运行建议只监听环回；容器内监听 `0.0.0.0:13000`，宿主端口只发布给代理。                               |
| `users.initialAdmin`                      | 空库首次初始化的管理员。设置唯一强密码；用户名、邮箱也可调整。改动这些值不会重置既有账号。                                   |
| `secrets.keys`                            | 主密钥。`config init` 生成，升级、重启和搬迁保留原值；密钥与数据库分开保护和备份。已有实例若仍有旧 `auth.secret`，一并保留。 |
| `app.sampleData` / `APP_SAMPLE_DATA`      | 生产保持关闭，避免写入演示数据。                                                                                             |

环境变量可覆盖 YAML；YAML 中写 `${变量}` 不会自动展开。凭据通过部署平台的密钥机制或 CLI `--from-env` 写入，不放在命令参数、源码、镜像或日志里。可从 `dist/variables.json` 查阅支持的运行变量，从 [配置示例](../config.example.yml) 查阅 YAML 结构。站内提醒无需邮箱插件；要启用邮件提醒，先按 [README 的续费提醒说明](../README.MD#手工台账与续费提醒)配置发件器与通知渠道，再试发给自己的已验证邮箱。

## 一、应用安装器

在服务器上以实际运行服务的账号执行。确保 `node --version` 为 24.x，`npm` 的全局 bin 在该账号的 `PATH`。以下 `read` 用 Bash，密码不写入历史；首装至少 12 字符。

```bash
npm install -g pm2@7.1.2
npm install -g ./t-one-installer-2.1.0-linux-x64.tgz
t-one --version

read -rs -p '初始管理员密码：' T_ONE_ADMIN_PASSWORD; printf '\n'
T_ONE_ADMIN_PASSWORD="$T_ONE_ADMIN_PASSWORD" t-one deploy \
  --dir /srv/t-one --origin https://t-one.example.com --base-path /main --port 13000
unset T_ONE_ADMIN_PASSWORD

t-one status --dir /srv/t-one
```

不指定目录时，使用当前账号的 `~/.local/share/t-one`，PM2 进程名为 `t-one`；使用其他目录时，进程名为 `t-one-<目录名>`。不指定公网源站时，默认按本地监听地址生成 URL，生产反代建议显式指定。默认管理员用户名为 `nocobase`。安装后确认 PM2 进程名、安装目录和 URL；如需随主机启动，执行 `pm2 startup` 并按其提示注册，再用部署账号执行 `pm2 save`。不要用另一个账号启动第二个 PM2 守护进程。

升级前先做[备份](#八备份升级与恢复)，验证并安装新 `.tgz`，然后只传同一 `--dir` 执行 `t-one deploy --dir /srv/t-one`。不要再次传端口、源站或挂载路径；升级保留 `config.yml`、`app.env` 与 `storage/`。此工具不接管手工部署；`DB_*` 覆盖会导致安装、升级或回滚被拒，应在 `config.yml` 配置实际数据库。需要回滚时，用 `t-one rollback --dir /srv/t-one`，先确认恢复旧库的写入损失边界。

## 二、NocoBase 通用安装器

### 在目标机直接安装归档

使用 [官方 `@nocobase/app-installer`](https://www.npmjs.com/package/@nocobase/app-installer)。以下固定与 v2.1.0 配套安装器相同的 `0.1.0-beta.11`。`npx --yes` 只确认 npx 安装依赖，不代替升级或回滚本身的授权。

```bash
npm install -g pm2@7.1.2
installer() { npx --yes --registry=https://registry.npmjs.org @nocobase/app-installer@0.1.0-beta.11 "$@"; }

read -rs -p '初始管理员密码：' BOOTSTRAP_ADMIN_PASSWORD; printf '\n'
BOOTSTRAP_ADMIN_PASSWORD="$BOOTSTRAP_ADMIN_PASSWORD" installer install /srv/t-one \
  --archive ./t-one-2.1.0-linux-x64.tar.gz --dialect sqlite \
  --origin https://t-one.example.com --base-path /main --port 13000 \
  --set-from-env users.initialAdmin.password=BOOTSTRAP_ADMIN_PASSWORD
unset BOOTSTRAP_ADMIN_PASSWORD
installer status --dir /srv/t-one
```

后续执行 `installer upgrade --dir /srv/t-one --archive /path/to/new-release.tar.gz`，核对备份和停机提示再确认。用 `installer rollback --dir /srv/t-one` 回到上一版本；可用 `--to` 指定已保留的发布。默认在升级执行过迁移或校验修复时恢复 SQLite 备份。非 SQLite 实例须先自行备份，通用安装器不替你恢复外部数据库；无人值守脚本仅在确认停机、备份和回滚方案后才给安装器本身加 `--yes`。

### 通过 SSH 或离线投递

在有网络的操作机全局安装 `@nocobase/app-installer@0.1.0-beta.11`，准备已验证服务器公钥的 SSH 别名 `t-one-prod`。目标机需具备 `tar`、Node.js 24 和全局 PM2，且非交互 SSH 会话也能找到它们。部署目录是远端绝对路径；归档是本地文件。安装器会上传归档及所需工具依赖，目标机无需 npm 或 pnpm 下载应用依赖。

```bash
npm install -g --registry=https://registry.npmjs.org @nocobase/app-installer@0.1.0-beta.11
read -rs -p '初始管理员密码：' BOOTSTRAP_ADMIN_PASSWORD; printf '\n'
BOOTSTRAP_ADMIN_PASSWORD="$BOOTSTRAP_ADMIN_PASSWORD" app-installer install \
  --ssh t-one-prod --dir /srv/t-one --archive ./t-one-2.1.0-linux-x64.tar.gz \
  --dialect sqlite --origin https://t-one.example.com --base-path /main \
  --set-from-env users.initialAdmin.password=BOOTSTRAP_ADMIN_PASSWORD
unset BOOTSTRAP_ADMIN_PASSWORD
app-installer status --ssh t-one-prod --dir /srv/t-one --json
```

升级改用 `app-installer upgrade --ssh t-one-prod --dir /srv/t-one --archive /path/to/new-release.tar.gz`；先核对确认要求再加 `--yes`。如果因超时收到 `REMOTE_STATE_UNKNOWN`，先查远端状态与日志，不能假定失败后立即重跑。网络隔离且不能 SSH 时，在操作机执行 `app-installer bundle --out installer.tar.gz`；转移工具包和应用归档，分别校验后把工具包解压到专用目录，在目标机改用 `node installer/bin/run.js` 调同样的本地 `install`、`status`、`upgrade`、`rollback` 命令。离线包不附带 Node.js 和 PM2。

## 三、独立 Node.js

以服务账号在目标目录解包。命令假设 `/path/to/` 已换为归档实际路径、`/srv/t-one` 已创建且为空。包内已有生产依赖；不要在解包目录重新安装开发依赖。

```bash
cd /srv/t-one
umask 077
tar -xzf /path/to/t-one-2.1.0-linux-x64.tar.gz
export APP_CONFIG_FILE=/srv/t-one/config.yml
export APP_STORAGE_DIR=/srv/t-one/storage
export APP_PUBLIC_ORIGIN=https://t-one.example.com APP_BASE_PATH=/main
export APP_SERVER_HOST=127.0.0.1 APP_SERVER_PORT=13000 APP_SAMPLE_DATA=false
mkdir -p "$APP_STORAGE_DIR"
node dist/cli/index.js config init --dialect sqlite
read -rs -p '初始管理员密码：' BOOTSTRAP_ADMIN_PASSWORD; printf '\n'
BOOTSTRAP_ADMIN_PASSWORD="$BOOTSTRAP_ADMIN_PASSWORD" node dist/cli/index.js config set \
  --from-env users.initialAdmin.password=BOOTSTRAP_ADMIN_PASSWORD
unset BOOTSTRAP_ADMIN_PASSWORD
node dist/cli/index.js config check
node dist/cli/index.js db apply --dry-run
node dist/cli/index.js db apply
```

生产可用 systemd 托管。下面示例中 `t-one` 是已创建的服务账号，`/usr/bin/node` 需替换为该服务器的 Node.js 24 可执行文件绝对路径。把单元保存为 `/etc/systemd/system/t-one.service`；不要在单元里写密钥或初始密码。

```ini
[Unit]
Description=T-One
After=network-online.target
Wants=network-online.target

[Service]
User=t-one
WorkingDirectory=/srv/t-one
Environment=NODE_ENV=production
Environment=APP_CONFIG_FILE=/srv/t-one/config.yml
Environment=APP_STORAGE_DIR=/srv/t-one/storage
Environment=APP_PUBLIC_ORIGIN=https://t-one.example.com
Environment=APP_BASE_PATH=/main
Environment=APP_SERVER_HOST=127.0.0.1
Environment=APP_SERVER_PORT=13000
Environment=APP_SAMPLE_DATA=false
ExecStart=/usr/bin/node /srv/t-one/dist/server/standalone.js
Restart=on-failure
UMask=0077

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now t-one
sudo systemctl status t-one
sudo journalctl -u t-one -n 100 --no-pager
```

已有运维平台时，也可让它以相同账号、目录和环境运行 `node dist/server/standalone.js`。如果自行用 PM2，启动的是 **`node` 命令**，不是把 `standalone.js` 交给 PM2 的 JavaScript 包装器：`pm2 start node --name t-one --interpreter none -- dist/server/standalone.js`（从应用目录执行）。选一种托管方式，不要同时启动。

升级时先在另一个目录解包，核对版本与平台；停旧进程并备份。保留上一份 `dist/`，将完整的新 `dist/` 换到原运行位置，不在旧目录上覆盖解压。保留配置和存储，用原环境跑 `config check`、`db apply --dry-run`、`db apply`，成功后再启动。也可由启动执行迁移和种子；若要求只在发布窗口显式执行，在 `database.connections.main.migrations.autoRun` 和 `database.connections.main.seeds.autoRun` 均设为 `false`，不要漏掉手动 `db apply`。

## 四、Docker / Compose

### 构建镜像

任选一种，在**构建机**执行；不要把运行配置和业务数据放进构建目录。

```bash
# 从正式发布源码的根目录构建。ARM64 改用 --platform linux/arm64。
docker build --platform linux/amd64 --build-arg PNPM_VERSION=11.11.0 -t t-one:2.1.0 .

# 或在空目录解压已验证的归档，用归档随附的 Dockerfile 打包。
tar -xzf /path/to/t-one-2.1.0-linux-x64.tar.gz
docker build --platform linux/amd64 --build-arg DIST=prebuilt -t t-one:2.1.0 .
```

`DIST=prebuilt` 不重编译应用，但构建阶段仍可能下载基础镜像和系统工具；真正离线的目标机用在联网构建机 `docker save` 导出的镜像，并在目标机校验后 `docker load`，不在离线机重新构建。`--platform` 必须与归档的 CPU、glibc 和 Node.js 主版本匹配，不将此包复制进 Alpine 镜像。源码构建支持 AMD64 和 ARM64；需要分发时推送到自己的镜像仓库，在生产按已校验的标签或 digest 使用。

如果已有 Kubernetes 等容器编排平台，可以使用自建镜像，但项目不提供 Helm Chart。仍按单副本、固定持久卷和对应挂载路径部署，并确保发布时先终止旧实例，再接入新实例，不让滚动发布的两个副本同时写同一 SQLite。不要把镜像部署本身当作高可用方案。

### 生成配置、启动容器

在独立的部署目录安排三个持久化目录，示例针对默认 rootful Docker 的镜像 UID/GID `1000:1000`。rootless 或 user namespace 环境按实际映射调整；不要把密钥文件改成全员可读。

```bash
sudo install -d -m 0700 -o 1000 -g 1000 config storage backups

docker run --rm --mount "type=bind,src=$PWD/config,dst=/setup" -e APP_CONFIG_FILE=/setup/config.yml \
  t-one:2.1.0 node dist/cli/index.js config init --dialect sqlite

read -rs -p '初始管理员密码：' BOOTSTRAP_ADMIN_PASSWORD; printf '\n'
printf '%s\n' "$BOOTSTRAP_ADMIN_PASSWORD" | docker run --rm -i \
  --mount "type=bind,src=$PWD/config,dst=/setup" -e APP_CONFIG_FILE=/setup/config.yml \
  t-one:2.1.0 sh -ec 'IFS= read -r BOOTSTRAP_ADMIN_PASSWORD; export BOOTSTRAP_ADMIN_PASSWORD; exec node dist/cli/index.js config set --from-env users.initialAdmin.password=BOOTSTRAP_ADMIN_PASSWORD'
unset BOOTSTRAP_ADMIN_PASSWORD
```

把下面内容保存为该部署目录的 `compose.yml`。宿主机反向代理走 `127.0.0.1:13000`。代理若也在容器内，应使用共享网络与 `app:13000`，不要把业务容器端口公开到公网。

```yaml
services:
  app:
    image: t-one:2.1.0
    init: true
    restart: unless-stopped
    environment:
      APP_PUBLIC_ORIGIN: https://t-one.example.com
      APP_BASE_PATH: /main
      APP_SAMPLE_DATA: 'false'
    ports:
      - '127.0.0.1:13000:13000'
    volumes:
      - ./config/config.yml:/app/config.yml:ro
      - ./storage:/app/storage
      - ./backups:/app/backups
```

```bash
docker compose config --quiet
docker compose run --rm --no-deps app node dist/cli/index.js config check
docker compose up -d
docker compose ps
docker compose logs --tail 100 app
```

不使用 Compose 时，可改用以下命令，**不要和 Compose 同时运行**：

```bash
docker run -d --name t-one --init --restart unless-stopped \
  -p 127.0.0.1:13000:13000 \
  -e APP_PUBLIC_ORIGIN=https://t-one.example.com -e APP_BASE_PATH=/main -e APP_SAMPLE_DATA=false \
  --mount "type=bind,src=$PWD/config/config.yml,dst=/app/config.yml,readonly" \
  --mount "type=bind,src=$PWD/storage,dst=/app/storage" \
  --mount "type=bind,src=$PWD/backups,dst=/app/backups" t-one:2.1.0
```

更新前备份并停止旧容器，获取新镜像，更新 `image` 后 `docker compose up -d`，配置、存储和备份目录继续挂载原路径。直接运行的方式对应为保留数据目录、替换旧容器并使用同样的参数启动。替换了宿主机上的 `config.yml` 文件后重建容器，以免单文件挂载仍指向旧文件。健康检查由镜像内置，随 `APP_BASE_PATH` 变化；诊断可用 `docker compose logs app` 或 `docker logs t-one`。

## 五、NocoBase Studio

这里是在**已有 Studio** 中部署天王看板，不是安装 Studio 本身。先在 Studio 确认 App ID、环境、用户权限、审批规则、公开 URL，以及运行时接受的是归档还是镜像。Studio 管理 URL 与部署后的应用 URL 不是同一个地址。不要仅因 Studio 自己使用 Docker，就推断其应用环境也接受镜像。

1. 准备与环境平台匹配的 `.tar.gz` 或镜像；归档环境若要求外部数据库，先[自行构建含对应驱动的包](#六从源码构建)，不要上传只含 SQLite 的发布包后再切方言。
2. 未关联源码仓库的 App，在 Studio 的发布上传页面上传应用归档、核对版本和 SHA-256，完成环境变量、数据库、存储与初始管理员设置，然后部署该发布。若需 API 自动化，按目标 Studio 已认证 OpenAPI（管理 URL 下的 `/api/swagger`）创建应用级上传票据（`deploy: false`），向它返回的地址提交二进制，使用票据凭据和 `X-Artifact-SHA256`、`X-Release-Deploy: false`，最后用返回的 Release ID 单独发起部署。不要用需要校验 Git 提交的构建上传命令替代。
3. 已关联仓库且 Studio 能核验构建来源时，可用下述 CLI 路径。从目标 Studio 的 **Use Studio in your agent** 入口获取 `nb-studio` 安装命令，不用 npm 猜包名。首次登录在浏览器批准设备授权。
4. 镜像环境按该环境的镜像仓库、凭据、部署登记和审批流程操作，不以归档命令替代。受保护环境按 Studio 提交部署申请并等待批准；上传成功不等于部署成功。

下面的仓库、提交、App ID 和文件必须与目标环境以及实际构建相符。示例中的归档须从所填提交构建；不要把当前 Git SHA 附会到其他来源的产物。

```bash
nb-studio --profile t-one-prod login --server https://studio.example.com/studio
nb-studio --profile t-one-prod whoami
nb-studio --profile t-one-prod docs deploy

nb-studio --profile t-one-prod deploy \
  --app t-one --repository 'mu-xiao-tan/t-one' --sha "$(git rev-parse HEAD)" \
  --file storage/exports/dist.tar.gz --json

# 已上传的发布，且环境允许直接部署时：
nb-studio --profile t-one-prod app deploy t-one --release "$RELEASE_ID" --wait true --json
```

另可用 `nb-studio --profile t-one-prod docs app`、`docs env` 和 `docs release` 查阅目标服务器命令。升级前确认该 App 自身的备份方式，不假设 Studio 的系统备份覆盖托管应用的数据。保存部署 ID、发布 ID 和构建 SHA；通过公网应用地址验收，不以 Studio 控制台显示「已上传」作为验收结果。

## 六、从源码构建

在独立、干净的构建工作区执行，优先固定到正式标签，不把生产的 `config.yml`、`.env` 或数据复制进去。先安装 Node.js 24、Git 和 `pnpm@11.11.0`；可使用支持该版本的 Corepack（若系统未提供，则单独安装该版本 pnpm），用 `pnpm --version` 确认。

```bash
git clone --branch v2.1.0 --depth 1 https://github.com/mu-xiao-tan/t-one.git
cd t-one
pnpm install --frozen-lockfile
DB_DIALECT=sqlite pnpm build --target linux-x64 --node-version 24 --tar
pnpm nocobase dist check
```

- `storage/exports/dist.tar.gz` 可用于前述各归档方式。在构建机生成对应的 npm 安装包时，再执行 `node scripts/pack-installer.mjs`。分发时保留应用版本和平台，生成并交付 SHA-256，例如 `sha256sum storage/exports/dist.tar.gz`。
- `linux-arm64` 用于 ARM64 glibc，`linux-x64-musl` 用于 x64 Alpine；同机可用 `--target current`。其他平台先用 `pnpm build --help` 查可选目标，并在真实目标运行验收。比对 `dist/package.json` 的 `nocobase.buildTarget`，SQLite 有原生模块，平台、libc 和 Node.js 不匹配时不能直接运行。
- 本机从源码目录跑生产构建也可以：先 `pnpm nocobase config init --dialect sqlite`，按[独立 Node.js](#三独立-nodejs)相同原则配置、检查并完成迁移，设置正确的配置与存储路径，再 `pnpm start`。生产长期运行仍交由服务管理器，不能靠前台终端或 `pnpm dev` 保活。
- CDN 是静态资产的可选配置，不是独立部署方式。源码构建使用 `CDN_BASE_URL=https://cdn.example.com/t-one/v2.1.0/`，Docker 源码构建则用同名 `--build-arg`。将 `dist/client/` 静态资源按原路径上传、开放所需跨源访问，保留旧版本资源。应用服务器仍须保留完整客户端并服务 HTML、API 和 WebSocket；对已打包资产改运行变量不会改变 CDN 地址。

### 使用其他数据库

v2.1.0 官方包只内置 SQLite 生产驱动。若目标需要 PostgreSQL、MySQL 或其他 NocoBase 方言，要在源码构建时把对应且兼容的 `@nocobase/db-*` 驱动放进 `dependencies`，而不是只改 YAML。以 PostgreSQL 为例：在没有运行配置的新源码工作区执行 `pnpm nocobase config init --dialect postgres`，它可将已预装驱动转入生产依赖并生成配置；也可按项目规则显式移入生产依赖并更新锁文件。改造后的构建用所需方言或专用构建配置，核对最终 `dist/package.json` 中的驱动。不要把实际连接密码带入构建机的产物。

部署端使用匹配方言的配置，预建专用数据库与必要 schema，赋予业务及迁移权限。在新建部署目录设置 `APP_CONFIG_FILE` 和 `APP_STORAGE_DIR` 后，用以下命令初始化并填写连接（其他必填项以 `requiredSettings` 为准）：

```bash
node dist/cli/index.js config init --dialect postgres --json
node dist/cli/index.js config set database.connections.main.host=db.example.com \
  database.connections.main.database=t_one database.connections.main.username=t_one
read -rs -p '数据库密码：' INFRA_DB_PASSWORD; printf '\n'
INFRA_DB_PASSWORD="$INFRA_DB_PASSWORD" node dist/cli/index.js config set \
  --from-env database.connections.main.password=INFRA_DB_PASSWORD
unset INFRA_DB_PASSWORD
node dist/cli/index.js config check
```

还需按独立部署设置应用管理员、访问地址和部署后的环境变量；如有 TLS 或 schema 要求，按数据库提供方配置。先在隔离环境跑迁移、最小业务流程和恢复演练；SQLite 验收不能证明其他方言兼容。修改方言或连接地址不会搬迁数据。导入基础台账 JSON 可迁移到期提醒规则（导入后保持关闭），但不会恢复账号、权限、负责人、额外收件人或渠道凭据。[查看基础数据迁移边界](../README.MD#数据备份与基础数据迁移)。

## 七、HTTPS 反向代理与验收

公开流量由 TLS 反向代理接入；确认它保留公网 Host 和协议、Cookie、WebSocket 升级及原始路径。下面是 Nginx 片段：`map` 放在 `http` 作用域，两个 `location` 放进已配置好 `t-one.example.com` 证书的 HTTPS `server`。`proxy_pass` **不带末尾 `/`**，否则 `/main/` 可能被剥掉。专用域名挂在根时，用 `location /` 替换 `/main/`，并删除 `/main` 重定向。

```nginx
map $http_upgrade $infra_connection_upgrade {
    default upgrade;
    '' close;
}

# 在已有 HTTPS server 内配置：
location = /main { return 308 /main/; }
location /main/ {
    client_max_body_size 20m;
    proxy_pass http://127.0.0.1:13000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $infra_connection_upgrade;
    proxy_read_timeout 300s;
}
```

代理到应用的请求上限要能容纳 16 MiB 基础数据包及请求开销；若另设 `api.bodyLimit` 或边缘网关限制，一并核对。启用前用 `nginx -t` 检查代理配置。

部署后执行以下验收：

1. 查看服务和迁移日志。从应用监听地址及真实用户入口分别请求探活，例如 `curl -fsS https://t-one.example.com/main/api/healthz`，应得到 `ok: true` 且 `basePath` 正确。
2. 从公网 URL 打开登录页，使用管理员登录；刷新深层台账页面，确认浏览器脚本、API、Cookie 与实时连接都正常。API 文档在 `/main/api/swagger/docs`，需要已登录会话或受支持的 API 凭据，不作为公开探活。
3. 显式给验收账号分配维护员或查阅员权限。维护账号创建、查询、编辑一条验收记录；查阅账号可读但不能修改（包括直接 API）。无权用户不应看到或访问 ROOT 备份功能。启用提醒或邮件时验证一次实际投递，不仅检查配置存在。
4. 重启进程或重建容器后确认记录、权限和配置仍在；记录应用版本、归档校验值或镜像 digest、迁移结果、部署时间和验证 URL。

| 现象                                                                | 优先检查                                                                                                         |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `BUILD_TARGET_MISMATCH`、`NODE_MISMATCH` 或 SQLite 原生模块加载失败 | 目标 CPU、libc、Node 主版本和归档元数据是否匹配。                                                                |
| 登录 `INVALID_ORIGIN`、回调跳错地址                                 | `APP_PUBLIC_ORIGIN` 是否与真实公网源站一致；代理是否保留原 Host、HTTPS 协议和挂载路径。                          |
| 探活成功但白屏、深层刷新 404 或 WebSocket 失败                      | `/main` 是否被代理重写，静态资源/CDN、`Upgrade` 头及公网路径是否一致。                                           |
| SQLite 只读、数据库变空或端口冲突                                   | 实际配置、存储挂载和写权限；是否存在 `DB_*` 覆盖、误连新库或另一个进程占用端口。先停止写入，不要重新初始化覆盖。 |
| 导入提前返回 `413`                                                  | 查边缘代理、Nginx 和应用 `api.bodyLimit`；代理放行不会改变数据包自身 16 MiB 上限。                               |
| 升级提示校验不一致                                                  | 核对目标版本和已执行迁移，不直接改历史文件或数据库校验记录；只有确认具体漂移及恢复路径后才授权修复。             |

## 八、备份、升级与恢复

**升级前保存四样东西**：已验证的数据归档、运行配置和原密钥、当前版本产物、需要单独保护的文件/外部存储。备份放在独立目录与异机安全存储；恢复演练先在隔离环境做。SQLite 在线写入可能留在 WAL，仅复制 `database.sqlite` 不足以保证在线快照完整。应用的归档命令备份受管库和受支持的本地 Drive 文件，但不包含运行配置和主密钥。业务 JSON 导出也不等于整实例备份。

独立部署在运行目录、以运行账号并使用服务的同一配置与环境执行；将 `/srv/backups` 换成已创建且有权限的备份目录。PM2 安装器托管的实例用 `status` 查当前发布，从该发布的 `dist/cli/index.js` 执行，并使用持久的 `config.yml`、`storage/` 和对应运行环境，不用构建机的默认配置。

```bash
backup="/srv/backups/t-one-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
node dist/cli/index.js backup create --output "$backup"
node dist/cli/index.js backup inspect "$backup"
node dist/cli/index.js backup verify "$backup"
```

Compose 对应为 `docker compose exec -T app node dist/cli/index.js backup create --output /app/backups/t-one-20261130.tar.gz`（改成唯一文件名），`inspect` 和 `verify` 同理。需要停服一致性快照时，先停应用再用 `backup create --offline`；在 Compose 中以 `docker compose run --rm --no-deps app` 执行 CLI。外部数据库和对象存储要按各自工具做协调备份，不能假定切换应用版本会恢复它们。

- **升级**：准备新产物，复查配置差异和迁移，在数据副本演练，停止写入、备份、切换和验证。安装器会管理它的发布目录；手工部署保留旧 `dist/`；Docker 保留旧镜像；Studio 保留对应发布记录。无需重做首装配置或重新生成密钥。
- **回滚**：只换旧程序不撤销 schema 变化。确认旧程序能读当前库，否则先停止服务并恢复与旧程序配套的数据。安装器回滚可能丢失备份之后的写入，不把默认回滚当作无损。
- **灾难恢复**：禁止并行写入；准备与备份匹配的程序、数据库、配置与原密钥。确认目标实例和恢复覆盖范围，先 `backup verify`，再在停服状态运行 `node dist/cli/index.js backup restore <归档路径>`（先看 `--help`）；Compose 用 `docker compose run --rm --no-deps app node dist/cli/index.js backup restore <容器内归档路径>`。外部数据和存储还原到一致的备份点，再进行完整公网验收。不要用 `db reset` 修复生产启动问题。
