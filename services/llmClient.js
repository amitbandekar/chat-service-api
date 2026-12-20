/**
 * OpenAI-compatible chat completion with retry/backoff for Xkiro free-tier
 * hiccups — without this, a 429/503 from the provider used to crash the whole
 * process (Render restarted and immediately fired a new proactive message).
 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

async function chatCompletionWithRetry(openai, params, { maxAttempts = 3 } = {}) {
    let lastErr;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await openai.chat.completions.create(params);
        } catch (err) {
            lastErr = err;
            const status = Number(err?.status) || Number(err?.response?.status) || 0;
            const retryable = status && RETRYABLE_STATUS.has(status);
            console.error(`[LLM] Attempt ${attempt}/${maxAttempts} failed${status ? ` (HTTP ${status})` : ''}: ${err.message}`);

            if (!retryable || attempt === maxAttempts) break;

            const waitMs = 2000 * Math.pow(4, attempt - 1); // 2s, then 8s
            console.warn(`[LLM] Retrying in ${waitMs / 1000}s...`);
            await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
    }
    throw lastErr;
}

function cleanReplyText(text) {
    return (text || '')
        .replace(/^["']|["']$/g, '')
        .replace(/(\[\d{1,2}:\d{2}\]\s*)+/g, '')
        .trim();
}

/**
 * Translate a good English draft into natural Romanized Marathi.
 * This is a naturalisation pass, not word-for-word translation: preserve
 * meaning/tone/facts, but rewrite the way Rutuja would actually type it.
 */
async function naturaliseToRomanizedMarathi(openai, model, userText, englishText) {
    const prompt = [
        'Translate and naturalise ONE WhatsApp reply from English into Romanized Marathi (Marathi written in Latin letters).',
        'Amit just said: ' + (userText || ''),
        'English draft meaning: ' + englishText,
        'Rules: preserve the SAME meaning, tone and facts. Do NOT translate word-for-word if it sounds awkward; rewrite it the way Rutuja would actually type it. 1 to 7 words, max one emoji at the end. Do not add new facts, names, numbers or topics. Output ONLY the Marathi reply.',
        "Natural examples: 'No rain here actually' -> 'ithe tr nahiy paus'; 'Put your phone down then' -> 'Phone thev mag'; 'I just ate, I am so tired' -> 'aatach jevle, khup thakle'."
    ].join('\n');

    const response = await chatCompletionWithRetry(openai, {
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.4,
        max_tokens: 60
    });

    return cleanReplyText(response.choices[0]?.message?.content);
}

module.exports = { chatCompletionWithRetry, naturaliseToRomanizedMarathi, cleanReplyText, RETRYABLE_STATUS };
