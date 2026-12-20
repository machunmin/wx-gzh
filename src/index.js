// Cloudflare Workers v2.0: SSE流式输出 + 超时自动降级 + Turnstile防刷 + IP限流 + 公众号引流配置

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

function translateHttpError(status, rawText, providerName) {
  if (status === 401 || status === 403) {
    return `${providerName} 接口鉴权失败（Key 无效、过期或账户未实名）`;
  }
  if (status === 404) {
    return `${providerName} 接口地址或模型名称填写有误 (404)`;
  }
  if (status === 429) {
    return `${providerName} 免费并发或今日额度已达上限 (429)`;
  }
  if (status >= 500) {
    return `${providerName} 服务端暂时繁忙 (${status})`;
  }
  return `${providerName} 返回异常 (${status}): ${rawText.slice(0, 120)}`;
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

  const systemPrompt = `当前写作赛道定位：${trackDesc}。请严格遵循用户指令中的语气、字数、排版和去AI味约束进行创作。不要把整篇文章包裹在 markdown 代码块（\`\`\`）里。`;

  // 安全函数式替换，避免 $ 符号被 JS replace 当作特殊占位符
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
6. **格式输出**：第一行用 # 写出暂定标题，正文分 3 个左右 ## 小标题，关键结论用 **加粗** 突出。`;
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
1. 结合公众号读者喜欢“实用、有好奇心、能解决具体痛点、带一点情绪共鸣”的特点，帮我拟 **10 个不同的标题**（控制在中文字数 22 字以内，不要做低俗标题党，要让读者一眼知道看这篇能得到什么好处）。输出格式用 ## 一、10个爆款备选标题 开头，并用 1. 2. 3. 序号列出。
2. 帮我优化一下文章的**前两段（黄金开头）**，消除机器味和铺垫废话，让读者点进来后在前 5 秒就想继续往下读完。输出格式用 ## 二、优化后的黄金前两段 开头。`;
  }

  return { systemPrompt, userPrompt };
}

async function verifyTurnstile(token, ip, secretKey) {
  if (!secretKey) return true;
  if (!token) return false;
  try {
    const formData = new FormData();
    formData.append("secret", secretKey);
    formData.append("response", token);
    if (ip) formData.append("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: formData,
    });
    const data = await res.json();
    return Boolean(data?.success);
  } catch {
    return false;
  }
}

async function checkAndConsumeRateLimit(env, ip) {
  if (!env.RATE_LIMIT_KV) return { allowed: true, remaining: null };
  const limit = Math.max(1, parseInt(env.DAILY_LIMIT || "15", 10));
  const nowUtc8 = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const key = `rl:${ip || "unknown"}:${nowUtc8}`;
  const current = parseInt((await env.RATE_LIMIT_KV.get(key)) || "0", 10);
  if (current >= limit) {
    return { allowed: false, limit, remaining: 0 };
  }
  await env.RATE_LIMIT_KV.put(key, String(current + 1), { expirationTtl: 86400 });
  return { allowed: true, limit, remaining: Math.max(0, limit - current - 1) };
}

// 发起带首包超时的流式请求，拿到首个有效 chunk 才锁定该引擎，否则抛出错误以自动切换备用引擎
async function openStreamWithFirstChunk({ endpoint, apiKey, model, providerName, systemPrompt, userPrompt }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort("首包响应超时(12s)"), 12000);

  let upstream;
  try {
    upstream = await fetch(endpoint, {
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
  } catch (err) {
    clearTimeout(timeoutId);
    throw new Error(`${providerName} 连接超时或网络中断`);
  }

  if (!upstream.ok) {
    clearTimeout(timeoutId);
    const errText = await upstream.text().catch(() => "");
    throw new Error(translateHttpError(upstream.status, errText, providerName));
  }

  if (!upstream.body) {
    clearTimeout(timeoutId);
    throw new Error(`${providerName} 未返回可读数据流`);
  }

  const reader = upstream.body.getReader();
  let firstResult;
  try {
    firstResult = await reader.read();
  } catch (err) {
    clearTimeout(timeoutId);
    throw new Error(`${providerName} 读取首包超时`);
  }
  clearTimeout(timeoutId);

  if (firstResult.done) {
    throw new Error(`${providerName} 返回空流`);
  }

  return { reader, firstValue: firstResult.value, providerName, model };
}

function createNormalizedSseResponse({ reader, firstValue, providerName, model, remaining }) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (obj) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };

      sendEvent({ type: "meta", provider: providerName, model, remaining });

      let buffer = "";
      const processRawChunk = (bytes, isFinal = false) => {
        buffer += decoder.decode(bytes, { stream: !isFinal });
        const lines = buffer.split(/\r?\n/);
        buffer = isFinal ? "" : lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") continue;

          try {
            const json = JSON.parse(payload);
            const delta = json?.choices?.[0]?.delta;
            const fullMsg = json?.choices?.[0]?.message;
            if (delta?.reasoning_content && !delta?.content) {
              sendEvent({ type: "thinking" });
            }
            const text = delta?.content || fullMsg?.content || "";
            if (text) {
              sendEvent({ type: "chunk", text });
            }
          } catch {
            // 忽略非标准心跳或分片残余
          }
        }
      };

      try {
        processRawChunk(firstValue, false);
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            processRawChunk(new Uint8Array(0), true);
            break;
          }
          processRawChunk(value, false);
        }
        sendEvent({ type: "done" });
      } catch (err) {
        sendEvent({ type: "error", error: `输出中断: ${err.message}` });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

function jsonError(error, status = 400) {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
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
      if (!draft || !draft.trim()) return jsonError("请先粘贴要打磨的文章正文", 400);
      if (draft.length > 20000) return jsonError("正文过长，请控制在 2 万字以内", 400);
    } else {
      if (!topic || !topic.trim()) return jsonError("请先填写今天的主题", 400);
      if (topic.length > 200) return jsonError("主题请控制在 200 字以内", 400);
    }

    const { systemPrompt, userPrompt } = buildPrompts({
      track,
      mode,
      topic,
      experience,
      draft,
      customPrompt,
    });

    // 1. 自带 Key 模式（BYOK）：不消耗站长额度，跳过密码和站长限流
    if (byok && byok.apiKey && byok.baseUrl && byok.model) {
      const opened = await openStreamWithFirstChunk({
        endpoint: normalizeEndpoint(byok.baseUrl),
        apiKey: byok.apiKey.trim(),
        model: byok.model.trim(),
        providerName: "自带接口",
        systemPrompt,
        userPrompt,
      });
      return createNormalizedSseResponse({ ...opened, remaining: null });
    }

    // 2. 站长访问密码校验（若未设置 ACCESS_PASSWORD 则为公开站点模式）
    if (env.ACCESS_PASSWORD && password !== env.ACCESS_PASSWORD) {
      return jsonError("访问密码错误或未填写", 401);
    }

    // 3. Turnstile 人机验证（若后台配置了密钥则强制校验）
    const clientIp = request.headers.get("CF-Connecting-IP") || "";
    if (env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY) {
      const valid = await verifyTurnstile(turnstileToken, clientIp, env.TURNSTILE_SECRET_KEY);
      if (!valid) {
        return jsonError("人机安全验证未通过或已过期，请刷新验证后重试", 403);
      }
    }

    // 4. 检查后台可用引擎
    const configured = getConfiguredProviders(env);
    if (configured.length === 0) {
      return jsonError("后台尚未配置任何免费 API Key，请在右上角或高级设置中填写你的自带 Key 使用。", 500);
    }

    // 5. KV 单 IP 每日限流检查（若绑定了 RATE_LIMIT_KV）
    const rateInfo = await checkAndConsumeRateLimit(env, clientIp);
    if (!rateInfo.allowed) {
      return jsonError(
        `今日免费公共额度已用完（每人每日限 ${rateInfo.limit} 次）。你可以在左下角“自带 Key”填入自己的免费 API 继续使用，或明天再来！`,
        429
      );
    }

    // 6. 引擎队列尝试（12秒首包超时自动降级到下一个可用引擎）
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
        const opened = await openStreamWithFirstChunk({
          endpoint,
          apiKey,
          model,
          providerName: cfg.name,
          systemPrompt,
          userPrompt,
        });
        return createNormalizedSseResponse({ ...opened, remaining: rateInfo.remaining });
      } catch (err) {
        errors.push(err.message);
      }
    }

    return jsonError(`当前免费引擎暂时不可用：${errors.join("；")}`, 502);
  } catch (err) {
    return jsonError(`请求异常: ${err.message}`, 500);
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
            turnstileSiteKey:
              env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY : "",
            hasRateLimit: Boolean(env.RATE_LIMIT_KV),
            dailyLimit: env.RATE_LIMIT_KV ? parseInt(env.DAILY_LIMIT || "15", 10) : null,
            promoWechatName: env.PROMO_WECHAT_NAME || "",
            promoText: env.PROMO_TEXT || "",
            availableProviders: getConfiguredProviders(env),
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
