import { config } from "dotenv";
config();

const API_URL = "https://api.zoom.us/v2";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function patchRTMSStatus(meetingId, token, action) {
  return fetch(`${API_URL}/live_meetings/${meetingId}/rtms_app/status`, {
    method: "PATCH",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action,
      settings: {
        client_id: process.env.ZM_RTMS_CLIENT
      }
    })
  });
}

async function startRTMS(meetingId, token) {
  if (!meetingId || !token) {
    console.error("Usage: npm run trigger <meeting_id> <access_token>");
    console.log("\n⚠️ 缺少参数：meeting_id 或 access_token");
    console.log("\n获取 Access Token 的方法：");
    console.log("1. 去 Zoom Marketplace -> Manage -> 你的 App -> Local Test");
    console.log("2. 找到 'Generate App Test Token'，点击生成并复制");
    process.exit(1);
  }

  console.log(`\n🚀 尝试通过 REST API 为会议 ${meetingId} 启动 RTMS...`);

  try {
    console.log("🛑 先停止旧 RTMS 状态，避免 Zoom 端卡在 started 但本地无推流...");
    const stopResponse = await patchRTMSStatus(meetingId, token, "stop");
    if (stopResponse.status === 204 || stopResponse.status === 200 || stopResponse.status === 202) {
      console.log("✅ 旧 RTMS 停止请求已发送");
    } else {
      const stopErrorData = await stopResponse.text();
      console.log(`ℹ️ 停止旧 RTMS 返回 ${stopResponse.status}，继续重新 start`);
      if (stopErrorData) {
        console.log(stopErrorData);
      }
    }

    await sleep(1500);

    const response = await patchRTMSStatus(meetingId, token, "start");

    if (response.status === 204 || response.status === 200 || response.status === 202) {
      console.log("✅ 请求发送成功！请检查你的 server 终端是否收到了 Webhook 事件。");
    } else {
      const errorData = await response.text();
      console.error(`❌ 请求失败，HTTP 状态码: ${response.status}`);
      try {
        console.error(JSON.stringify(JSON.parse(errorData), null, 2));
      } catch {
        console.error(errorData);
      }

      if (response.status === 401) {
        console.error("💡 提示权鉴失败：Token 无效或已过期，或者 App 没有包含 `meeting:update:participant_rtms_app_status` scope。");
        process.exit(2); // exit 2 = token expired/invalid
      } else if (response.status === 403) {
        console.error("💡 提示没有权限：请确保这端 Token 的用户是该会议的主持人 (Host)。");
        process.exit(3);
      }
      process.exit(1);
    }
  } catch (error) {
    console.error("❌ 网络请求失败:", error.message);
    process.exit(1);
  }
}

// 支持从 package.json schema 获取参数或环境变量
const meetingId = process.argv[2];
const token = process.argv[3] || process.env.ZOOM_TEST_TOKEN;

startRTMS(meetingId, token);
