// Cloudflare Workers (含 Static Assets) 完整入口文件: src/index.js

const PROVIDERS = {
  deepseek: {
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/chat/completions",
    defaultModel: "deepseek-flash",
    envKey: "DEEPSEEK_API_KEY",
    envModel: "DEEPSEEK_MODEL",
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
  custom: {
    name: "自定义/国内引擎",
    endpoint: "",
    defaultModel: "",
    envKey: "CUSTOM_API_KEY",
    envModel: "CUSTOM_MODEL",
    envUrl: "CUSTOM_BASE_URL",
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

function buildPrompts({ track, mode, topic, experience, draft, customPrompt }) {
  const trackMap = {
    home: "家居好物与平价生活用品实测（真实、对比鲜明、重细节、给读者省钱避坑）",
    health: "中老年养生食谱与居家日常健康（合规红线：只聊家常食材做法与日常习惯，绝对禁止写治病、替代药物、医疗诊断）",
    work: "职场效率与打工人实用技能（可直接落地的步骤、高情商话术、省事工具）",
    family: "育儿经验、家庭极简省钱与出行攻略（算清账目、真实清单、帮家庭少花冤枉钱）",
    custom: "生活实用经验分享（接地气、有干货、能帮读者解决具体问题）",
  };
  const trackDesc = trackMap[track] || trackMap.custom;

  const systemPrompt = `当前写作赛道定位：${trackDesc}。请严格遵循用户指令中的语气、字数、排版和去AI味约束进行创作。`;

  // 如果用户在网页端勾选并微调了提示词，直接按微调后的模板替换占位符
  if (customPrompt && customPrompt.trim()) {
    const finalPrompt = customPrompt
      .replace(/\{\{主题\}\}/g, topic || "")
      .replace(/\{\{细节\}\}/g, experience || "")
      .replace(/\{\{正文\}\}/g, draft || "");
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
1. 结合公众号读者喜欢“实用、有好奇心、能解决具体痛点、带一点情绪共鸣”的特点，帮我拟 **10 个不同的标题**（控制在中文字数 22 字以内，不要做低俗标题党，要让读者一眼知道看这篇能得到什么好处）。输出格式用 ## 一、10个爆款备选标题 开头。
2. 帮我优化一下文章的**前两段（黄金开头）**，消除机器味和铺垫废话，让读者点进来后在前 5 秒就想继续往下读完。输出格式用 ## 二、优化后的黄金前两段 开头。`;
  }

  return { systemPrompt, userPrompt };
}

async function callOpenAICompatible({ endpoint, apiKey, model, systemPrompt, userPrompt }) {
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
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const data = await response.json();
  let content = data?.choices?.[0]?.message?.content || "";
  // 自动清理推理模型可能带出的 <think>...</think> 标签
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!content) throw new Error("模型返回内容为空");
  return content;
}

async function handlePost(request, env) {
  try {
    const body = await request.json();
    const { track, mode, topic, experience, draft, customPrompt, provider = "auto", password, byok } = body;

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

    // 自带 Key 模式（BYOK）
    if (byok && byok.apiKey && byok.baseUrl && byok.model) {
      const content = await callOpenAICompatible({
        endpoint: normalizeEndpoint(byok.baseUrl),
        apiKey: byok.apiKey.trim(),
        model: byok.model.trim(),
        systemPrompt,
        userPrompt,
      });
      return new Response(
        JSON.stringify({ ok: true, content, usedProvider: "自带接口", usedModel: byok.model }),
        { headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    // 环境变量访问密码校验
    if (env.ACCESS_PASSWORD && password !== env.ACCESS_PASSWORD) {
      return new Response(JSON.stringify({ ok: false, error: "访问密码错误或未填写" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    const configured = getConfiguredProviders(env);
    if (configured.length === 0) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "后台尚未配置任何 API Key，请在 Cloudflare 变量中添加或使用下方“自带 Key”功能。",
        }),
        { status: 500, headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    // 决定尝试顺序：指定引擎优先，其余自动兜底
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
        const content = await callOpenAICompatible({
          endpoint,
          apiKey,
          model,
          systemPrompt,
          userPrompt,
        });
        return new Response(
          JSON.stringify({ ok: true, content, usedProvider: cfg.name, usedModel: model }),
          { headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      } catch (err) {
        errors.push(`${cfg.name}: ${err.message}`);
      }
    }

    return new Response(
      JSON.stringify({ ok: false, error: `所有已配置接口均调用失败：${errors.join(" | ")}` }),
      { status: 502, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: `请求异常: ${err.message}` }), {
      status: 500,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 后端 API 路由
    if (url.pathname === "/api/generate") {
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({
            requirePassword: Boolean(env.ACCESS_PASSWORD),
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

    // 静态页面路由（托管 public/index.html）
    return env.ASSETS.fetch(request);
  },
};
