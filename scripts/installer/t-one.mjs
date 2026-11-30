#!/usr/bin/env node
import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';

process.umask(0o077);

const manifest = JSON.parse(
  await readFile(new URL('package.json', import.meta.url), 'utf8'),
);
const version = manifest.dependencies['@nocobase/app-installer'];
const defaultDir = join(homedir(), '.local', 'share', 't-one');
const installerRoot = dirname(
  createRequire(import.meta.url).resolve(
    '@nocobase/app-installer/package.json',
  ),
);
const archive = join(import.meta.dirname, 'dist.tar.gz');
const [command, ...args] = process.argv.slice(2);

try {
  if (
    !command ||
    ['--help', '-h', 'help'].includes(command) ||
    args.includes('--help')
  ) {
    console.log(`用法：
  t-one deploy [--dir <目录>] [--port <端口>] [--origin <公开源站>] [--base-path <挂载路径>]
  t-one status [--dir <目录>]
  t-one rollback [--dir <目录>]

默认安装目录：${defaultDir}
首次 deploy 从 T_ONE_ADMIN_PASSWORD 读取初始管理员密码并启动服务。
后续 deploy 升级同一目录，保留配置和数据；端口、源站及挂载路径只在首装时指定。`);
  } else if (command === '--version') {
    console.log(manifest.version);
  } else {
    const { values } = parseArgs({
      args,
      options: {
        dir: { type: 'string' },
        ...(command === 'deploy' && {
          port: { type: 'string' },
          origin: { type: 'string' },
          'base-path': { type: 'string' },
        }),
      },
    });
    if (values.dir === '') throw new Error('安装目录不能为空。');
    const dir = resolve(values.dir ?? defaultDir);
    const password = process.env.T_ONE_ADMIN_PASSWORD;
    delete process.env.T_ONE_ADMIN_PASSWORD;
    if (command === 'deploy') {
      const installed = lstatSync(join(dir, 'installer.json'), {
        throwIfNoEntry: false,
      });
      if (installed) {
        if (Object.keys(values).some((key) => key !== 'dir')) {
          throw new Error(
            '升级保留现有端口、源站和挂载路径；请勿传入首装选项。',
          );
        }
        await checkInstallation(dir);
        process.exitCode = await run([
          'upgrade',
          '--dir',
          dir,
          '--archive',
          archive,
          '--yes',
        ]);
        if (process.exitCode === 0) await checkHealth(dir);
      } else {
        if (!password || password.length < 12) {
          throw new Error(
            '首装须通过 T_ONE_ADMIN_PASSWORD 提供至少 12 个字符的管理员密码。',
          );
        }
        if (process.env.INITIAL_ADMIN_PASSWORD !== undefined) {
          throw new Error(
            '请先移除 INITIAL_ADMIN_PASSWORD，避免覆盖首装密码。',
          );
        }
        checkDatabaseEnvironment(process.env);
        process.exitCode = await run(
          [
            'install',
            '--dir',
            dir,
            '--name',
            basename(dir) === 't-one' ? 't-one' : `t-one-${basename(dir)}`,
            '--archive',
            archive,
            '--dialect',
            'sqlite',
            '--set-from-env',
            'users.initialAdmin.password=T_ONE_ADMIN_PASSWORD',
            ...Object.entries(values)
              .filter(([key]) => key !== 'dir')
              .flatMap(([key, value]) => [`--${key}`, value]),
          ],
          { password },
        );
        if (process.exitCode === 0) await checkHealth(dir);
      }
    } else if (command === 'status' || command === 'rollback') {
      await checkInstallation(dir, command === 'rollback');
      process.exitCode = await run([command, '--dir', dir]);
    } else {
      throw new Error(`不支持的命令：${command}。请运行 t-one --help。`);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

async function checkInstallation(dir, changesData = true) {
  const state = JSON.parse(await readFile(join(dir, 'installer.json'), 'utf8'));
  if (state.appName !== 't-one' || state.source?.kind !== 'archive') {
    throw new Error('目标目录不是由部署包管理的天王看板实例。');
  }
  if (!changesData) return;

  const appEnv = parseEnv(await readFile(join(dir, 'app.env'), 'utf8'));
  if (
    appEnv.APP_CONFIG_FILE !== join(dir, 'config.yml') ||
    appEnv.APP_STORAGE_DIR !== join(dir, 'storage')
  ) {
    throw new Error(
      '配置和存储必须保留在安装目录中，确保升级与回滚可备份实际数据库。',
    );
  }
  checkDatabaseEnvironment({ ...process.env, ...appEnv });
}

function checkDatabaseEnvironment(env) {
  // 官方安装器按 config.yml 识别并备份 SQLite，不能让运行时改用未备份的库。
  if (Object.keys(env).some((key) => key.startsWith('DB_'))) {
    throw new Error(
      '安装、升级和回滚不接受 DB_* 环境覆盖，请在 config.yml 中设置数据库。',
    );
  }
}

async function run(argv, { password, stdout } = {}) {
  const { runInstaller } = await import(
    pathToFileURL(join(installerRoot, 'dist/cli.js'))
  );
  const { runCommand } = await import(
    pathToFileURL(join(installerRoot, 'dist/lib/run-command.js'))
  );
  const key = 'T_ONE_ADMIN_PASSWORD';
  if (password !== undefined) process.env[key] = password;
  try {
    return await runInstaller({
      argv,
      version,
      stdout,
      run(command, args, options) {
        if (
          password === undefined ||
          (args[1] === 'config' &&
            args[2] === 'set' &&
            args.includes(`users.initialAdmin.password=${key}`))
        ) {
          return runCommand(command, args, options);
        }
        // 密码只交给写配置的 CLI；不能进入 PM2 常驻进程或进程列表快照。
        const env = { ...(options?.env ?? process.env) };
        delete env[key];
        return runCommand(command, args, { ...options, env });
      },
    });
  } finally {
    delete process.env[key];
  }
}

async function checkHealth(dir) {
  // 同一部署包的升级可能是空操作；已停止的实例不能报告为部署成功。
  let output = '';
  const code = await run(['status', '--dir', dir, '--json'], {
    stdout: {
      write(chunk) {
        output += chunk;
      },
    },
  });
  const status = code === 0 ? JSON.parse(output).result : null;
  if (!status?.health.ok || status.process?.status !== 'online') {
    throw new Error('实例未通过健康检查，请运行 t-one status 查看状态。');
  }
}
