import http from 'http';
import { config } from 'dotenv';

config();

const port = 3000;
const clientId = process.env.ZM_RTMS_CLIENT;
const clientSecret = process.env.ZM_RTMS_SECRET;
const redirectUri = `http://localhost:${port}/callback`;

if (!clientId || !clientSecret) {
  console.error("❌ 缺少配置：请确保 .env 文件中存在 ZM_RTMS_CLIENT 和 ZM_RTMS_SECRET");
  process.exit(1);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  
  if (url.pathname === '/callback') {
    const code = url.searchParams.get('code');
    if (!code) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('没有在 URL 中找到 Authorization Code');
      return;
    }
    
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('✅ 授权成功！请回到 Terminal 终端查看获取到的 Access Token。你可以关闭此页面了。');
    
    console.log('\n⏳ 探测到授权 Code，正在向 Zoom 请求换取 Access Token...');
    
    const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    
    try {
      const response = await fetch(`https://zoom.us/oauth/token`, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code,
          redirect_uri: redirectUri
        })
      });
      
      const data = await response.json();
      if (data.access_token) {
        console.log('\n🎉 成功获取 Access Token ！！！\n');
        
        // 显示 Zoom 实际授予的 scopes
        if (data.scope) {
          console.log("=== 实际授予的 Scopes ===");
          console.log(data.scope);
          if (data.scope.includes('meeting:update:participant_rtms_app_status')) {
            console.log("✅ 包含 RTMS 触发权限！方案 B 可以使用。");
          } else {
            console.log("⚠️  不包含 meeting:update:participant_rtms_app_status，方案 B 的 trigger 会报 4711 错误！");
          }
          console.log("");
        }
        
        console.log("=====================================================");
        console.log(data.access_token);
        console.log("=====================================================\n");
        console.log('现在你可以使用这个 token 运行方法 B 了：');
        console.log(`npm run trigger <你的会议ID> <上面那一长串Token>`);
      } else {
        console.error('❌ 获取失败:', data);
      }
    } catch (e) {
      console.error('❌ 网络报错:', e);
    }
    
    // 成功后自动退出进程
    setTimeout(() => process.exit(0), 1000);
  } else {
    res.writeHead(404);
    res.end();
  }
});

server.listen(port, "0.0.0.0", () => {
  // 必须显式请求所有需要的 scopes，否则 Zoom 只给默认 scope，Token 里就不包含 RTMS 权限
  const scopes = [
    'meeting:update:participant_rtms_app_status',
    'rtms:read:rtms_started',
    'rtms:read:rtms_stopped',
    'rtms:read:rtms_interrupted',
    'meeting:read:meeting_audio',
    'meeting:read:meeting_transcript',
  ].join(' ');
  const authUrl = `https://zoom.us/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scopes)}`;
  console.log(`\n======================================`);
  console.log(`🔑 Zoom OAuth Token 全自动获取脚本`);
  console.log(`======================================`);
  console.log(`\n【请先执行第 1 步】`);
  console.log(`请去 Zoom Marketplace 的 App 配置页面，左侧找到 "OAuth"`);
  console.log(`确保你的 Redirect URL for OAuth 和 OAuth allow lists 中添加了以下地址：`);
  console.log(`👉 ${redirectUri}`);
  console.log(`\n【再执行第 2 步】`);
  console.log(`按住 Cmd 键，直接点击并在浏览器打开下面这个授权链接：`);
  console.log(`👉 ${authUrl}`);
  console.log(`\n⏳ 正在监听 3000 端口，等待授权回调...\n`);
});
