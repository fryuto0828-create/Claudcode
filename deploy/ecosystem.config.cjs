// pm2 で常時稼働させる場合（Mac / Windows / Linux 共通）
//   npm i -g pm2 && pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup
module.exports = {
  apps: [{
    name: 'ai-company',
    script: 'src/index.js',
    cwd: __dirname + '/..',
    autorestart: true,
    max_restarts: 50,
    restart_delay: 10000,
  }],
};
