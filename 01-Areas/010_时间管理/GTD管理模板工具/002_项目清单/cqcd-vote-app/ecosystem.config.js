module.exports = {
  apps: [{
    name: 'cqcd-vote-app',
    script: './server.js',
    env: {
      PORT: process.env.PORT || 3000,
      NODE_ENV: 'production'
    }
  }]
};
