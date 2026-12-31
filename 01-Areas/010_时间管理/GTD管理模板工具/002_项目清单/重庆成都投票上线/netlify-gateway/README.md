# 重庆成都投票入口

仅 public/ 发布到静态站点，netlify/edge-functions/vote.js 由 Netlify 部署。正式发布前将 replace-vote-host 替换为已归属本账号的 Netlify 站点名。必须校验生产主机名和写请求 Origin。不得把私信、认证配置、Blob 密钥、SQLite 数据或旧站登录 Cookie 放进发布目录。

API 和图片沿用原 Vercel 服务。两个入口共用同一份投票数据，浏览器 Cookie 按域名隔离，用户在新入口需重新登录。切换入口前在无代理网络验证 HTTPS、私有图片、双账号读写、注销与原票一致性。回退时恢复原链接即可，无需还原或覆盖投票库。
