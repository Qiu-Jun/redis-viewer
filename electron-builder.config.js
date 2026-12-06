/**
 * electron-builder 打包配置：Win / Mac / Linux 三平台
 * 图标由 `npm run icons` 生成到 build/（源文件 src/assets/logo.svg）
 * 注意：
 *  - 跨平台打 Linux 包不稳定，建议在 Linux 本机或 CI 上构建；
 *  - ssh2 等原生模块需在 CI 中为每个平台分别构建；
 *  - Mac 正式发布需要签名与公证，本地测试可不签。
 */
module.exports = {
  appId: 'com.redisviewer.app',
  productName: 'RedisViewer',
  directories: {
    output: 'release'
  },
  files: ['out/**'],
  // build/ 是 electron-builder 的 buildResources 目录，不会进入应用包；
  // 托盘/窗口图标通过 extraFiles 放到 resources/ 供运行时读取
  extraFiles: [
    { from: 'build/icon.png', to: 'resources/' },
    { from: 'build/icons', to: 'resources/' }
  ],
  asar: true,
  // 配置后本地构建会额外产出 latest.yml（自动更新描述文件）；
  // 部署时把 release/ 下的安装包 + latest.yml 上传到该目录即可启用「检查更新」
  publish: {
    provider: 'generic',
    url: 'https://env-00jxgnbpjqmg-static.normal.cloudstatic.cn/desktop' 
  },
  win: {
    target: ['nsis', 'portable', 'msi'],
    icon: 'build/icon.ico'
  },
  nsis: {
    oneClick: false, // 向导式安装，允许选择安装目录
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'RedisViewer'
  },
  msi: {
    oneClick: false, // 向导式安装（可选安装目录），适合企业环境
    runAfterFinish: true
  },
  mac: {
    target: ['dmg'],
    icon: 'build/icon.icns'
  },
  linux: {
    target: ['AppImage', 'deb', 'rpm'],
    category: 'Development',
    icon: 'build/icons' // 目录约定：512x512.png / 256x256.png / ...
  }
}
