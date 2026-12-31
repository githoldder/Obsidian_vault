# 重庆成都投票入口

正式地址为 https://cqcd-trip-a7e7c5.netlify.app/ 。仅 public/ 发布到静态站点，functions/vote.mjs 为实际使用的 Netlify Node 函数。使用与正式发布一致的命令，在本目录执行以下操作。

```sh
netlify deploy --prod --site cqcd-trip-a7e7c5 --no-build --functions functions --dir public
```

已验证的生产主机名固定在 vote.mjs 中。不得上传私信、认证配置、Blob 密钥、SQLite 数据或旧站登录 Cookie。选票和图片均需登录，写入检查来源和 CSRF 令牌。

新旧入口共用原 Vercel 服务和同一份数据。Cookie 按域名隔离，首次使用新入口需重新登录。若要回退，使用 Netlify 项目内之前的可用部署或原链接，无需覆盖投票库。不得停用原 Vercel 项目。
