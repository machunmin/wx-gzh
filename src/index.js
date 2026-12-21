// Cloudflare Workers v3.2: 全平台矩阵 + SSE流式 + 公平KV限流 + 抗双栈2小时通行证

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
  return clean.endsWith("/chat/completions") ? clean : `${clean}/chat/completions`;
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
  if (status === 401 || status === 403) return `${providerName} 接口鉴权失败（Key 无效、过期或账户未实名）`;
  if (status === 404) return `${providerName} 接口地址或模型名称填写有误 (404)`;
  if (status === 429) return `${providerName} 免费并发或今日额度已达上限 (429)`;
  if (status >= 500) return `${providerName} 服务端暂时繁忙 (${status})`;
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

  const systemPrompt = `当前垂直赛道定位：${trackDesc}。请严格遵循指令中的人味口吻、字数、排版和去AI味约束。不要把整篇输出包裹在 \`\`\` 代码块里。`;

  if (customPrompt && customPrompt.trim()) {
    const finalPrompt = customPrompt
      .replace(/\{\{主题\}\}/g, () => topic || "")
      .replace(/\{\{细节\}\}/g, () => experience || "")
      .replace(/\{\{正文\}\}/g, () => draft || "");
    return { systemPrompt, userPrompt: finalPrompt };
  }

  const expText = experience || "请结合普通人日常真实生活场景，合理补充使用细节和避坑提醒";
  let userPrompt = "";

  // ===== 1. 微信公众号系列 =====
  if (mode === "article") {
    userPrompt = `请扮演一位有多年生活经验、说话真诚接地气的普通人，帮我写一篇微信公众号文章。

【文章主题】：${topic}
【我想表达的真实核心内容/经历】：${expText}

【写作要求（必须严格遵守）】：
1. **黄金开头**：前 150 字直接戳中生活痛点或说出反差感，不要出现“随着时代的发展”、“总而言之”、“众所周知”这种像教科书或机器人的废话。
2. **手机阅读排版**：通篇使用像和朋友微信聊天一样的口语短句。**每段绝对不超过 3 句话（约 60 字）**，段与段之间空行，方便手机阅读。
3. **真情实感**：保留缺点或避坑提醒（比如哪个地方容易踩坑），不要全篇吹捧，这样读者才信任。
4. **字数控制**：800～1000 字左右，干脆利落，不注水。
5. **互动结尾**：结尾留一个能让读者在评论区留言的小问题（例如：“你家里也有类似鸡肋或好用的东西吗？评论区聊聊”）。
6. **格式输出**：第一行用 # 写出暂定标题，正文分 3 个左右 ## 小标题，关键结论用 **加粗** 突出。`;
  } else if (mode === "xiaolvshu") {
    userPrompt = `我想在微信公众号发一篇“贴图（小绿书）”短内容，我会配 3～6 张实拍图/文字图。请帮我写一段配合图片的文案。

【内容主题】：${topic}
【图片内容说明】：${expText}

【写作要求】：
1. 字数控制在 **200～350 字**，短小精悍，一眼能看完。
2. 多用项目符号（如 ✅、❌ 或 1. 2. 3.）列出重点结论。
3. 语气像发朋友圈分享好东西一样自然真实，结尾引导大家点赞、收藏或评论提问，并附上 3 个精准话题标签。
4. 第一行用 # 写出 1 个 18 字以内的短标题，关键重点用 **加粗** 突出。`;
  } else if (mode === "polish") {
    userPrompt = `这是我刚刚写好/修改完的公众号文章正文：
"""
${draft}
"""

请帮我做两件事：
1. 结合公众号读者喜欢“实用、有好奇心、能解决具体痛点、带一点情绪共鸣”的特点，帮我拟 **10 个不同的标题**（控制在中文字数 22 字以内，不要做低俗标题党，要让读者一眼知道看这篇能得到什么好处）。输出格式用 ## 一、10个爆款备选标题 开头，并用 1. 2. 3. 序号列出。
2. 帮我优化一下文章的**前两段（黄金开头）**，消除机器味和铺垫废话，让读者点进来后在前 5 秒就想继续往下读完。输出格式用 ## 二、优化后的黄金前两段 开头。`;
  }

  // ===== 2. 小红书爆款笔记系列 =====
  else if (mode === "xhs_note") {
    userPrompt = `请扮演一位高网感的小红书真实博主，帮我写一篇高赞高收藏的爆款图文笔记。

【笔记主题】：${topic}
【实拍细节/个人感受】：${expText}

【写作要求】：
1. 第一行用 # 写出 1 个 **18字以内** 的吸睛小红书标题（带 1 个合适 Emoji，体现痛点/数字/反差）。
2. 正文前给出 **## 封面图大字建议**（1 句 6-10 字的醒目主标题 + 1 句 10 字以内副标题，方便直接做首图卡片）。
3. **## 笔记正文** 控制在 300～500 字：多用短句、空行和项目符号（💡、✅、⚠️），语气真诚像闺蜜/朋友种草或避坑，必须包含至少 1 个缺点或避坑提醒。
4. 结尾留 1 个自然引导评论互动的问题，最后一行附上 **5～7 个精准搜索标签**（如 #居家好物 #省钱攻略）。`;
  } else if (mode === "xhs_polish") {
    userPrompt = `这是我写的笔记正文：
"""
${draft}
"""

请结合小红书搜索流量和首图点击规律帮我做两件事：
1. 用 ## 一、10个小红书高点击标题 开头，用 1. 2. 3. 列出 10 个 18 字以内的标题（带 Emoji，涵盖痛点对比、低成本、避坑劝退等风格）。
2. 用 ## 二、3组首图封面大字文案 开头，给出 3 组适合直接印在封面图上的大字标题组合（主标题+副标题），让人一眼滑不过去。`;
  }

  // ===== 3. 短视频 / 带货口播脚本系列 =====
  else if (mode === "video_script") {
    userPrompt = `请扮演一位懂完播率和转化的短视频编导，帮我写一份 **35～50 秒（约 180～260 字纯口播词）** 的抖音/视频号口播脚本。

【视频主题】：${topic}
【产品卖点/核心经验】：${expText}

【输出格式要求】：
1. 第一行用 # 写出发布时用的短视频标题（带互动悬念）。
2. 用 ## 小标题按时间轴拆成 4 段，每段包含 **[画面/动作提示]** 和 **口播台词**（台词要极其口语化、断句短、好上口）：
   - ## 一、0-3秒 黄金钩子（直接用反常识/痛点提问留住人）
   - ## 二、4-18秒 痛点共鸣与对比
   - ## 三、19-35秒 核心干货 / 实测效果展示（带 1 个真实注意点增强信任）
   - ## 四、结尾 丝滑引导（引导点赞收藏、评论区互动或看左下角）`;
  } else if (mode === "video_hooks") {
    userPrompt = `请围绕主题【${topic}】和卖点【${expText}】，帮我写 **10 句短视频前 3 秒黄金开头钩子**。
要求：
1. 第一行用 # 写出主题概括。
2. 用 ## 10个前3秒黄金完播开头 开头，用 1. 2. 3. 列出 10 句台词（每句控制在 15-25 个字，念出来只需 3 秒，包含好奇型、劝退型、痛点直击型、数字反差型）。`;
  }

  // ===== 4. 闲鱼 / 拼多多卖货文案系列 =====
  else if (mode === "xy_listing") {
    userPrompt = `请扮演一位非常懂平台搜索排名和买家心理的资深卖家，帮我写一篇高曝光、高转化的闲鱼/拼多多商品文案。

【商品名称/品类】：${topic}
【商品细节/价格/成色或卖点】：${expText}

【写作要求】：
1. 第一行用 # 写出一个 **30字以内的高搜索权重标题**（自然融入买家高频搜索关键词 + 核心属性词，不堆砌乱码）。
2. 正文分成 3 个 ## 小标题：
   - ## 一、为什么出/推荐理由（用真诚的个人口吻，打消买家疑虑）
   - ## 二、商品核心细节与实拍说明（分点用 ✅ 列出尺寸/成色/适用人群，提前写清小瑕疵或注意事项反而成交更快）
   - ## 三、发货与售后承诺（爽快、靠谱，引导直接拍或私信沟通，末尾附 5 个搜索热词）`;
  } else if (mode === "xy_reply") {
    userPrompt = `我在闲鱼/拼多多卖【${topic}】，补充情况：【${expText}】。
请帮我整理一套高情商客服/沟通话术，用 ## 分成 3 部分：
1. ## 一、买家砍价太狠怎么高情商回绝（既保住利润又不把人聊跑）
2. ## 二、买家已读不回怎么催单（不招人烦的自然话术）
3. ## 三、常见质量/运费疑问防扯皮回复`;
  }

  return { systemPrompt, userPrompt };
}

async function verifyTurnstile(token, ip, secretKey) {
  if (!secretKey) return true;
  if (!token) return false;
  try {
    const formData = new FormData();
    formData.append("secret", secretKey.trim());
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

// 用设备 User-Agent + 国家码生成轻量指纹，避免手机切换 4G/WiFi 或双栈 IP 跳变导致误杀 403
async function getClientFingerprint(request) {
  const ua = (request.headers.get("User-Agent") || "unknown").slice(0, 120);
  const country = request.headers.get("CF-IPCountry") || "XX";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ua}|${country}`));
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signPassToken(secret, fp, ttlSeconds = 7200) {
  const exp = Date.now() + ttlSeconds * 1000;
  const payload = `${exp}.${fp}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret.trim()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  const sigHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payload}.${sigHex}`;
}

async function verifyPassToken(cookieHeader, secret, fp) {
  if (!cookieHeader || !secret) return false;
  const match = cookieHeader.match(/(?:^|;\s*)wx_human=([^;]+)/);
  if (!match) return false;
  const parts = decodeURIComponent(match[1]).split(".");
  if (parts.length !== 3) return false;
  const [expStr, cookieFp, sigHex] = parts;
  const exp = parseInt(expStr, 10);
  if (!exp || Date.now() > exp || cookieFp !== fp) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret.trim()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const expectedBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${expStr}.${cookieFp}`)
  );
  const expectedHex = Array.from(new Uint8Array(expectedBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return sigHex === expectedHex;
}

// 1. 只读检查额度（不消耗 KV 写入额度）
async function peekRateLimit(env, ip) {
  if (!env.RATE_LIMIT_KV) return { allowed: true, key: null, current: 0, limit: null };
  const limit = Math.max(1, parseInt(env.DAILY_LIMIT || "15", 10));
  const nowUtc8 = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const key = `rl:${ip || "unknown"}:${nowUtc8}`;
  const current = parseInt((await env.RATE_LIMIT_KV.get(key)) || "0", 10);
  return { allowed: current < limit, key, current, limit };
}

// 2. 只有当 AI 接口成功连接并出流后才真正扣减 1 次
async function consumeRateLimit(env, rateState) {
  if (!env.RATE_LIMIT_KV || !rateState?.key) return null;
  const nextCount = rateState.current + 1;
  try {
    await env.RATE_LIMIT_KV.put(rateState.key, String(nextCount), { expirationTtl: 86400 });
  } catch {
    // 即使 KV 写入偶发波动也不中断已成功建立的 AI 输出流
  }
  return Math.max(0, rateState.limit - nextCount);
}

async function openStreamWithFirstChunk({ endpoint, apiKey, model, providerName, systemPrompt, userPrompt }) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort("首包响应超时"), 12000);

  let upstream;
  try {
    upstream = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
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
  } catch {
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
    throw new Error(`${providerName} 未返回数据流`);
  }

  const reader = upstream.body.getReader();
  let firstResult;
  try {
    firstResult = await reader.read();
  } catch {
    clearTimeout(timeoutId);
    throw new Error(`${providerName} 读取首包超时`);
  }
  clearTimeout(timeoutId);

  if (firstResult.done) throw new Error(`${providerName} 返回空流`);
  return { reader, firstValue: firstResult.value, providerName, model };
}

function createNormalizedSseResponse({ reader, firstValue, providerName, model, remaining, setCookieHeader }) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      sendEvent({ type: "meta", provider: providerName, model, remaining });

      let buffer = "";
      let emittedContentChars = 0;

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
            if (json?.error?.message) {
              throw new Error(json.error.message);
            }
            const delta = json?.choices?.[0]?.delta;
            const fullMsg = json?.choices?.[0]?.message;
            if (delta?.reasoning_content && !delta?.content) sendEvent({ type: "thinking" });
            const text = delta?.content || fullMsg?.content || "";
            if (text) {
              emittedContentChars += text.length;
              sendEvent({ type: "chunk", text });
            }
          } catch (err) {
            if (err && err.message && !err.message.includes("JSON")) {
              throw err;
            }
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
        if (emittedContentChars === 0) {
          sendEvent({
            type: "error",
            error: "模型未返回有效正文（可能触发了上游内容限制或临时波动），请微调主题词或切换引擎重试。",
          });
        } else {
          sendEvent({ type: "done" });
        }
      } catch (err) {
        sendEvent({ type: "error", error: `输出异常: ${err.message}` });
      } finally {
        controller.close();
      }
    },
  });

  const headers = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
  };
  if (setCookieHeader) {
    headers["Set-Cookie"] = setCookieHeader;
  }

  return new Response(stream, { headers });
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

    const isDraftMode = mode === "polish" || mode === "xhs_polish";
    if (isDraftMode) {
      if (!draft || !draft.trim()) return jsonError("请先粘贴要打磨的文章正文", 400);
      if (draft.length > 20000) return jsonError("正文请控制在 2 万字以内", 400);
    } else {
      if (!topic || !topic.trim()) return jsonError("请先填写主题或商品名", 400);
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

    // 1. 自带 Key 模式（BYOK）
    if (byok && byok.apiKey && byok.baseUrl && byok.model) {
      const opened = await openStreamWithFirstChunk({
        endpoint: normalizeEndpoint(byok.baseUrl),
        apiKey: byok.apiKey.trim(),
        model: byok.model.trim(),
        providerName: "自带接口",
        systemPrompt,
        userPrompt,
      });
      return createNormalizedSseResponse({ ...opened, remaining: null, setCookieHeader: "" });
    }

    // 2. 密码校验
    if (env.ACCESS_PASSWORD && password !== env.ACCESS_PASSWORD) {
      return jsonError("访问密码错误或未填写", 401);
    }

    // 3. Turnstile 验证（支持抗双栈 2 小时通行证 Cookie）
    const clientIp = request.headers.get("CF-Connecting-IP") || "";
    const fp = await getClientFingerprint(request);
    const siteKey = (env.TURNSTILE_SITE_KEY || "").trim();
    const secretKey = (env.TURNSTILE_SECRET_KEY || "").trim();
    let newPassCookie = "";

    if (siteKey && secretKey) {
      const hasPass = await verifyPassToken(request.headers.get("Cookie"), secretKey, fp);
      if (!hasPass) {
        const valid = await verifyTurnstile(turnstileToken, clientIp, secretKey);
        if (!valid) return jsonError("人机安全验证未通过或已过期，请完成下方验证后重试", 403);
        const signed = await signPassToken(secretKey, fp, 7200);
        newPassCookie = `wx_human=${encodeURIComponent(signed)}; Max-Age=7200; Path=/; HttpOnly; Secure; SameSite=Lax`;
      }
    }

    // 4. 可用引擎检查
    const configured = getConfiguredProviders(env);
    if (configured.length === 0) {
      return jsonError("后台尚未配置免费 API Key，请在“自带 Key”中填入你的 Key 使用。", 500);
    }

    // 5. 只读检查 KV 每日限流（成功连上 AI 后才扣减）
    const rateState = await peekRateLimit(env, clientIp);
    if (!rateState.allowed) {
      return jsonError(
        `今日免费公共额度已用完（每人每日限 ${rateState.limit} 次）。你可以在左下角“自带 Key”填入自己的免费 API 继续无限使用！`,
        429
      );
    }

    // 6. 引擎队列尝试（12秒超时自动切换）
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
          apiKey: apiKey.trim(),
          model: model.trim(),
          providerName: cfg.name,
          systemPrompt,
          userPrompt,
        });
        const remaining = await consumeRateLimit(env, rateState);
        return createNormalizedSseResponse({
          ...opened,
          remaining,
          setCookieHeader: newPassCookie,
        });
      } catch (err) {
        errors.push(err.message);
      }
    }

    return jsonError(`当前免费引擎暂时不可用（未扣减您的次数）：${errors.join("；")}`, 502);
  } catch (err) {
    return jsonError(`请求异常: ${err.message}`, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/generate") {
      if (request.method === "GET") {
        const fp = await getClientFingerprint(request);
        const siteKey = (env.TURNSTILE_SITE_KEY || "").trim();
        const secretKey = (env.TURNSTILE_SECRET_KEY || "").trim();
        const turnstileVerified =
          siteKey && secretKey
            ? await verifyPassToken(request.headers.get("Cookie"), secretKey, fp)
            : true;

        return new Response(
          JSON.stringify({
            requirePassword: Boolean(env.ACCESS_PASSWORD),
            turnstileSiteKey: siteKey && secretKey ? siteKey : "",
            turnstileVerified,
            hasRateLimit: Boolean(env.RATE_LIMIT_KV),
            dailyLimit: env.RATE_LIMIT_KV ? parseInt(env.DAILY_LIMIT || "15", 10) : null,
            promoWechatName: env.PROMO_WECHAT_NAME || "",
            promoText: env.PROMO_TEXT || "",
            availableProviders: getConfiguredProviders(env),
          }),
          { headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }
      if (request.method === "POST") return handlePost(request, env);
      return new Response(null, { status: 405 });
    }
    return env.ASSETS.fetch(request);
  },
};
