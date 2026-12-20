// Cloudflare Workers v2.0: SSE流式输出 + 超时自动兜底 + Turnstile防刷 + 可选KV限流 + 公开引流配置

const PROVIDERS = {
  deepseek: {
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/chat/completions",
    defaultModel: "deepseek-flash",
    envKey: "DEEPSEEK_API_KEY",
    envModel: "DEEPSEEK_MODEL",
  },
  custom: {
    name: "自定义/国内引擎",
    endpoint: "",
    defaultModel: "",
    envKey: "CUSTOM_API_KEY",
    envModel: "CUSTOM_MODEL",
    envUrl: "CUSTOM_BASE_URL",
  },
  gemini: {
    name: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    defaultModel: "gemini-3-flash-preview",
    envKey: "GEMINI_API_KEY",
    envModel: "GEMINI_MODEL",
  },
  groq: {
    name: "Groq (极速LPU)",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    defaultModel: "qwen/qwen3.8-27b",
    envKey: "GROQ_API_KEY",
    envModel: "GROQ_MODEL",
  },
};

function normalizeEndpoint(url) {
  if (!url) return "";
  const clean = url.trim().replace(/\/+$/, "");
  if (clean.endsWith("/chat/completions")) return clean;
  return `${clean}/chat/completions`;
}

function getConfiguredProviders(env) {
  const list = [];
  if (env.DEEPSEEK_API_KEY) list.push("deepseek");
  if (env.CUSTOM_API_KEY && env.CUSTOM_BASE_URL) list.push("custom");
  if (env.GEMINI_API_KEY) list.push("gemini");
  if (env.GROQ_API_KEY) list.push("groq");
  return list;
}

function friendlyHttpError(status, providerName, rawErr) {
  if (status === 401 || status === 403) {
    return `${providerName} 接口鉴权失败（HTTP ${status}）：请检查 API Key 是否填错、过期或账号欠费。`;
  }
  if (status === 404) {
    return `${providerName} 地址或模型不存在（HTTP 404）：请检查 Base URL 或模型名称是否拼写正确。`;
  }
  if (status === 429) {
    return `${providerName} 今日免费额度或并发频率已满（HTTP 429），系统正在尝试切换其他引擎或请稍后再试。`;
  }
  if (status >= 500) {
    return `${providerName} 官方服务器暂时繁忙（HTTP ${status}）。`;
  }
  return `${providerName} 请求错误（HTTP ${status}）：${rawErr.slice(0, 120)}`;
}

function buildPrompts({ track, mode, topic, experience, draft, customPrompt }) {
  const trackMap = {
    home: "家居好物与平价生活用品实测（真实、对比鲜明、重细节、给读者省钱避坑）",
    health: "中老年养生食谱与居家日常健康（合规红线：只聊家常食材做法与日常习惯，绝对禁止写治病、替代药物、医疗诊断）",
    work: "职场效率与打工人实用技能（可直接落地的步骤、高情商话术、省事工具）",
    family: "育儿经验、家庭极简省钱与出行攻略（算清账目、真实清单、帮家庭少花冤枉钱）",
    custom: "生活实用经验分享（接地气、有干货、能帮读者解决具体问题）",
  };
  const trackDesc = trackMap[track] || trackMap.custom;

  const systemPrompt = `当前写作赛道定位：${trackDesc}。请严格遵循用户指令中的语气、字数、排版和去AI味约束进行创作。不要把整篇文章包裹在 \`\`\`markdown 代码块里，直接输出正文。`;

  // 修复原版 String.replace 对 $ 符号解析的隐患，改为安全函数替换
  if (customPrompt && customPrompt.trim()) {
    const finalPrompt = customPrompt
      .replace(/\{\{主题\}\}/g, () => topic || "")
      .replace(/\{\{细节\}\}/g, () => experience || "")
      .replace(/\{\{正文\}\}/g, () => draft || "");
    return { systemPrompt, userPrompt: finalPrompt };
  }

  let userPrompt = "";

  // 【模板 1：写 800～1200 字长图文】
  if (mode === "article") {
    userPrompt = `请扮演一位有多年生活经验、说话真诚接地气的普通人，帮我写一篇微信公众号文章。

【文章主题】：${topic}
【我想表达的真实核心内容/经历】：${experience || "请结合普通人日常真实生活场景，合理补充真实使用体验和踩坑细节"}

【写作要求（必须严格遵守）】：
1. **黄金开头**：前 150 字直接戳中生活痛点或说出反差感，不要出现“随着时代的发展”、“总而言之”、“众所周知”这种像教科书或机器人的废话。
2. **手机阅读排版**：通篇使用像和朋友微信聊天一样的口语短句。**每段绝对不超过 3 句话（约 60 字）**，段与段之间空行，方便手机阅读。
3. **真情实感**：保留缺点或避坑提醒（比如哪个地方容易踩坑），不要全篇吹捧，这样读者才信任。
4. **字数控制**：800～1000 字左右，干脆利落，不注水。
5. **互动结尾**：结尾留一个能让读者在评论区留言的小问题（例如：“你家里也有类似鸡肋或好用的东西吗？评论区聊聊”）。
6. **格式输出**：第一行用 # 写出暂定标题（22字以内），正文分 3 个左右 ## 小标题，关键结论用 **加粗** 突出。`;
  }
  // 【模板 2：写“贴图 / 小绿书”短图文】
  else if (mode === "xiaolvshu") {
    userPrompt = `我想在微信公众号发一篇“贴图（小绿书）”短内容，我会配 3～6 张实拍图/文字图。请帮我写一段配合图片的文案。

【内容主题】：${topic}
【图片内容说明】：${experience || "3～6张普通人手机实拍对比图或要点卡片图"}

【写作要求】：
1. 字数控制在 **200～350 字**，短小精悍，一眼能看完。
2. 多用项目符号（如 ✅、❌ 或 1. 2. 3.）列出重点结论。
3. 语气像发朋友圈分享好东西一样自然真实，结尾引导大家点赞、收藏或评论提问，并附上 3 个精准话题标签。
4. 第一行用 # 写出 1 个 18 字以内的短标题，关键重点用 **加粗** 突出。`;
  }
  // 【模板 3：爆款标题 & 黄金开头打磨神器】
  else if (mode === "polish") {
    userPrompt = `这是我刚刚写好/修改完的公众号文章正文：
"""
${draft}
"""

请帮我做两件事：
1. 结合公众号读者喜欢“实用、有好奇心、能解决具体痛点、带一点情绪共鸣”的特点，帮我拟 **10 个不同的标题**（控制在中文字数 22 字以内，不要做低俗标题党，要让读者一眼知道看这篇能得到什么好处）。输出格式用 ## 一、10个爆款备选标题 开头，下面用 1. 到 10. 列出。
2. 帮我优化一下文章的**前两段（黄金开头）**，消除机器味和铺垫废话，让读者点进来后在前 5 秒就想继续往下读完。输出格式用 ## 二、优化后的黄金前两段 开头。`;
  }

  return { systemPrompt, userPrompt };
}

// 校验 Cloudflare Turnstile 无感人机验证
async function verifyTurnstile(token, secret, ip) {
  if (!secret) return true;
  if (!token) return false;
  const form = new URLSearchParams();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);

  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  const data = await res.json();
  return Boolean(data.success);
}

// 可选：基于 Cloudflare KV 的单 IP 每日限流（未绑定 KV 时自动跳过）
async function checkRateLimit(env, ip) {
  if (!env.RATE_LIMIT_KV) return { allowed: true };
  const limit = parseInt(env.DAILY_LIMIT || "10", 10);
  if (!limit || limit <= 0) return { allowed: true };

  try {
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const key = `rl:${today}:${ip || "anon"}`;
    const current = parseInt((await env.RATE_LIMIT_KV.get(key)) || "0", 10);
    if (current >= limit) {
      return { allowed: false, limit };
    }
    await env.RATE_LIMIT_KV.put(key, String(current + 1), { expirationTtl: 86400 });
    return { allowed: true, remaining: limit - current - 1 };
  } catch {
    // KV 写入达到免费上限时降级放行，不影响网站可用性
    return { allowed: true };
  }
}

function sseEncode(event, dataObj) {
  return `event: ${event}\ndata: ${JSON.stringify(dataObj)}\n\n`;
}

// 发起带 15 秒首包超时保护的流式请求
async function fetchStreamWithTimeout({ endpoint, apiKey, model, systemPrompt, userPrompt, providerName }) {
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(new Error("连接超时(15s)")), 15000);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.75,
        stream: true,
      }),
      signal: controller.signal,
    });

    clearTimeout(connectTimer);

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(friendlyHttpError(response.status, providerName, errText));
    }

    return response;
  } catch (err) {
    clearTimeout(connectTimer);
    if (err.name === "AbortError") {
      throw new Error(`${providerName} 响应超时（超过15秒未返回），已自动尝试备用接口。`);
    }
    throw err;
  }
}

// 将上游模型的 SSE 或 JSON 响应统一转为干净的自定义 SSE 流（同时过滤 <think> 标签）
function createUnifiedSseStream(upstreamRes, providerName, model) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");
  const contentType = upstreamRes.headers.get("content-type") || "";

  return new ReadableStream({
    async start(controller) {
      const send = (event, obj) => controller.enqueue(encoder.encode(sseEncode(event, obj)));
      send("meta", { provider: providerName, model });

      // 如果上游未返回 SSE 流而直接返回整包 JSON
      if (contentType.includes("application/json")) {
        try {
          const data = await upstreamRes.json();
          let text = data?.choices?.[0]?.message?.content || "";
          text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
          if (text) send("delta", { text });
          send("done", {});
        } catch (err) {
          send("error", { message: err.message });
        } finally {
          controller.close();
        }
        return;
      }

      const reader = upstreamRes.body.getReader();
      let sseBuffer = "";
      let pendingText = "";
      let inThink = false;
      let sentThinkNotice = false;

      const flushCleanText = (chunkText, isEnd = false) => {
        if (chunkText) pendingText += chunkText;

        while (pendingText.length > 0) {
          if (!inThink) {
            const idx = pendingText.indexOf("<think>");
            if (idx !== -1) {
              if (idx > 0) send("delta", { text: pendingText.slice(0, idx) });
              inThink = true;
              pendingText = pendingText.slice(idx + 7);
              if (!sentThinkNotice) {
                send("status", { text: "🧠 模型正在构思结构，马上出字..." });
                sentThinkNotice = true;
              }
            } else {
              const lastLt = pendingText.lastIndexOf("<");
              if (!isEnd && lastLt !== -1 && "<think>".startsWith(pendingText.slice(lastLt))) {
                if (lastLt > 0) send("delta", { text: pendingText.slice(0, lastLt) });
                pendingText = pendingText.slice(lastLt);
                break;
              } else {
                send("delta", { text: pendingText });
                pendingText = "";
              }
            }
          } else {
            const idx = pendingText.indexOf("</think>");
            if (idx !== -1) {
              inThink = false;
              pendingText = pendingText.slice(idx + 8);
            } else {
              if (!isEnd && pendingText.length > 8) {
                pendingText = pendingText.slice(-8);
              }
              break;
            }
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split("\n");
          sseBuffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.replace(/\r$/, "").trim();
            if (!line || !line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") continue;

            try {
              const json = JSON.parse(payload);
              const delta = json?.choices?.[0]?.delta;
              if (delta?.reasoning_content && !sentThinkNotice) {
                send("status", { text: "🧠 模型正在构思结构，马上出字..." });
                sentThinkNotice = true;
              }
              if (delta?.content) {
                flushCleanText(delta.content, false);
              }
            } catch {
              // 忽略非标准心跳行
            }
          }
        }

        flushCleanText("", true);
        send("done", {});
      } catch (err) {
        send("error", { message: `流式读取中断：${err.message}` });
      } finally {
        controller.close();
      }
    },
  });
}

async function handlePost(request, env) {
  try {
    const body = await request.json();
    const {
      track,
      mode,
      topic,
      experience,
      draft,
      customPrompt,
      provider = "auto",
      password,
      turnstileToken,
      byok,
    } = body;

    if (mode === "polish") {
      if (!draft || !draft.trim()) {
        return new Response(JSON.stringify({ ok: false, error: "请先粘贴要打磨的文章正文" }), {
          status: 400,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
    } else if (!topic || !topic.trim()) {
      return new Response(JSON.stringify({ ok: false, error: "请先填写主题" }), {
        status: 400,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    const { systemPrompt, userPrompt } = buildPrompts({
      track,
      mode,
      topic,
      experience,
      draft,
      customPrompt,
    });

    const clientIp = request.headers.get("CF-Connecting-IP") || "";

    // 1. 自带 Key 模式（BYOK）直接放行，不消耗站长额度
    if (byok && byok.apiKey && byok.baseUrl && byok.model) {
      const upstream = await fetchStreamWithTimeout({
        endpoint: normalizeEndpoint(byok.baseUrl),
        apiKey: byok.apiKey.trim(),
        model: byok.model.trim(),
        systemPrompt,
        userPrompt,
        providerName: "自带接口",
      });
      const stream = createUnifiedSseStream(upstream, "自带接口", byok.model.trim());
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }

    // 2. 站长密码校验（若设置了 ACCESS_PASSWORD）
    if (env.ACCESS_PASSWORD && password !== env.ACCESS_PASSWORD) {
      return new Response(JSON.stringify({ ok: false, error: "访问密码错误或未填写" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    // 3. 公开模式 Turnstile 人机校验（若配置了 TURNSTILE_SECRET_KEY 且未设置密码）
    if (!env.ACCESS_PASSWORD && env.TURNSTILE_SECRET_KEY) {
      const humanOk = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET_KEY, clientIp);
      if (!humanOk) {
        return new Response(
          JSON.stringify({ ok: false, error: "请先完成页面下方的人机安全验证再点击生成。" }),
          { status: 403, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }
    }

    // 4. 可选 KV 限流检查
    const rl = await checkRateLimit(env, clientIp);
    if (!rl.allowed) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: `今日免费体验次数（${rl.limit}次/天）已用完，欢迎明天再来，或在左下角【自带 API Key】填入你自己的免费 Key 无限使用！`,
        }),
        { status: 429, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    // 5. 多引擎轮询与自动故障转移
    const configured = getConfiguredProviders(env);
    if (configured.length === 0) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "后台尚未配置任何 API Key，请在 Cloudflare 后台添加环境变量或使用左下角【自带 API Key】功能。",
        }),
        { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    let queue = configured;
    if (provider !== "auto" && configured.includes(provider)) {
      queue = [provider, ...configured.filter((p) => p !== provider)];
    }

    const errors = [];
    for (const key of queue) {
      const cfg = PROVIDERS[key];
      const apiKey = env[cfg.envKey];
      const model = (cfg.envModel && env[cfg.envModel]) || cfg.defaultModel;
      const endpoint = cfg.envUrl ? normalizeEndpoint(env[cfg.envUrl]) : cfg.endpoint;

      if (!apiKey || !endpoint || !model) continue;

      try {
        const upstream = await fetchStreamWithTimeout({
          endpoint,
          apiKey,
          model,
          systemPrompt,
          userPrompt,
          providerName: cfg.name,
        });
        const stream = createUnifiedSseStream(upstream, cfg.name, model);
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
          },
        });
      } catch (err) {
        errors.push(err.message);
      }
    }

    return new Response(
      JSON.stringify({ ok: false, error: `所有可用引擎均调用失败：${errors.join(" | ")}` }),
      { status: 502, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: `请求异常：${err.message}` }), {
      status: 500,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/generate") {
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({
            requirePassword: Boolean(env.ACCESS_PASSWORD),
            availableProviders: getConfiguredProviders(env),
            turnstileSiteKey: !env.ACCESS_PASSWORD && env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY || "" : "",
            dailyLimit: env.RATE_LIMIT_KV ? parseInt(env.DAILY_LIMIT || "10", 10) : 0,
            branding: {
              wechatName: env.WECHAT_NAME || "",
              wechatSlogan: env.WECHAT_SLOGAN || "",
            },
          }),
          { headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }
      if (request.method === "POST") {
        return handlePost(request, env);
      }
      return new Response(null, { status: 405 });
    }

    return env.ASSETS.fetch(request);
  },
};
