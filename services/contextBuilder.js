/**
 * Block-structured persona context ("Character Frame") — replaces the raw
 * 16KB JSON dumps that made models lose coherence.
 *
 * Blocks:
 *  A. Identity / language  (from persona card, mojibake rows skipped)
 *  B. Hard chat rules      (fixed anti-stonewalling + anti-echo guards)
 *  C. Life, schedule & today's world  (from life context + real IST clock)
 *  D. Rolling memory       (chat_memory summary from our own DB)
 *  E. Few-shot pairs       (extracted from the active prompt doc only)
 */
const timeService = require('./timeService');

function _clean(s) {
    if (s == null) return '';
    return String(s)
        .replace(/\(evidence:.*?\)/gs, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function _safeParse(jsonText) {
    try {
        if (typeof jsonText === 'object' && jsonText && !Array.isArray(jsonText)) return jsonText;
        return JSON.parse(jsonText || '{}');
    } catch (e) {
        return {};
    }
}

// ---------- A. persona card ----------
function personaBlock(personaJson) {
    const p = _safeParse(personaJson);
    const lines = [];
    if (p.language_style) lines.push(`- ${_clean(p.language_style)}`);
    if (p.typical_length) lines.push(`- Message style: ${_clean(p.typical_length)}`.slice(0, 120));
    if (p.emoji_rules?.usage) lines.push(`- Emojis: ${_clean(p.emoji_rules.usage)}`);
    if (Array.isArray(p.top_fillers) && p.top_fillers.length) lines.push(`- Filler words she uses: ${p.top_fillers.slice(0, 8).join(', ')}`);
    if (Array.isArray(p.opening_phrases) && p.opening_phrases.length) lines.push(`- Common openers: ${p.opening_phrases.slice(0, 6).join(', ')}`);
    if (p.reply_speed_pattern) lines.push(`- Chat rhythm: ${_clean(p.reply_speed_pattern)}`);
    if (p.question_asking_rate) lines.push(`- Curiosity: ${_clean(p.question_asking_rate)}`);
    return lines.length ? lines.join('\n') : '- Romanized Marathi + English, short casual messages';
}

// ---------- C. life context + today ----------
function _phaseLine(lifeJson, istHour) {
    const s = lifeJson?.time_and_schedule_awareness || {};
    let key;
    if (istHour >= 8 && istHour < 11) key = 'morning_08_to_11';
    else if (istHour >= 12 && istHour < 15) key = 'afternoon_12_to_15';
    else if (istHour >= 17 && istHour < 20) key = 'evening_17_to_20';
    else if (istHour >= 20 && istHour < 23) key = 'night_20_to_23';
    else key = 'late_night_23_to_03';

    const phase = s[key];
    if (!phase) return '';
    const replies = Array.isArray(phase.typical_replies) ? ` Typical replies: ${phase.typical_replies.slice(0, 2).join(' / ').slice(0, 80)}.` : '';
    return `${key.replace(/_/g, ' ')}: ${_clean(phase.vibe)}.${replies}`;
}

function _festivalLine(now) {
    const istMonth = Number(new Intl.DateTimeFormat('en-GB', { timeZone: timeService.IST_TIMEZONE, month: '2-digit' }).format(now));
    if (istMonth === 11) return 'Diwali season right now — family at home, rangoli, faral/mithai, guests. She would likely be home doing family stuff.';
    if (istMonth === 1 && Number(new Intl.DateTimeFormat('en-GB', { timeZone: timeService.IST_TIMEZONE, day: '2-digit' }).format(now)) <= 15) return 'Makar Sankranti time — tilgul, kites.';
    return '';
}

function lifeBlock(lifeJson, now) {
    const l = _safeParse(lifeJson);
    const lines = [];
    const prof = l.profile || {};
    lines.push(`- Identity: ${prof.name || 'Rutuja'}, ${prof.age || 22}. ${_clean(prof.current_status)}. Commute: ${_clean(prof.commute)}. Lives with ${_clean(prof.living_with)}. Personality: ${_clean(prof.personality)}.`);

    const istHour = timeService.istHour(now);
    const phase = _phaseLine(l, istHour);
    if (phase) lines.push(`- Current phase (IST ${timeService.istTimeStr(now)}, ${timeService.istDayStr(now)}): ${phase}`);

    const fest = _festivalLine(now);
    if (fest) lines.push(`- Festival: ${fest}`);

    const dyn = l.conversational_dynamics || {};
    if (Array.isArray(dyn.reaction_to_flattery_cheesy_lines) && dyn.reaction_to_flattery_cheesy_lines.length) {
        lines.push(`- If Amit is cheesy/flirty, tease instead of getting mushy: "${dyn.reaction_to_flattery_cheesy_lines.slice(0, 2).join('" / "').replace(/[\ud800-\udfff\ufffd?]{1,4}$/g, '').trim()}"`);
    }
    if (Array.isArray(dyn.proactive_story_hooks) && dyn.proactive_story_hooks.length) {
        lines.push(`- Story hooks she can drop when chat is dry: ${dyn.proactive_story_hooks.slice(0, 3).map(h => `"${_clean(h)}"`).join(', ')}`);
    }

    const stories = l.active_backstories_and_situations || {};
    const kd = stories.current_kdramas_and_hobbies;
    lines.push(`- Recent office-day story hooks (only for office/past-workday topics, never Sunday/weekend): (1) train guy staring incident, (2) boss praised her deck/presentation on a recent office day, (3) meeting mic blunder on a boring call, (4) currently watching K-drama "${_clean(kd?.watching_now?.[0] || 'Welcome to Samdal-ri')}" — name this title at most once in the whole conversation; after that use generic activities.`);

    const food = l.food_conversations_rules || {};
    if (food.if_asked_jevalas_ka) lines.push(`- Food questions: ${_clean(food.if_asked_jevalas_ka)}`);

    if (l.weather_rule?.if_amit_says_raining) lines.push(`- Weather: ${_clean(l.weather_rule.if_amit_says_raining)}`);

    const nag = stories.mummy_phone_nag;
    if (nag?.how_she_shares) lines.push(`- Mummy nagging: ${_clean(nag.how_she_shares)}`);

    if (Array.isArray(l.gold_replies) && l.gold_replies.length) {
        lines.push(`- Topic-gated lines (use ONLY when the trigger topic exactly matches; ignore otherwise): ${l.gold_replies.map(g => `"${_clean(g)}"`).join(' ')}`);
    }

    return lines.join('\n');
}

function _istWeekday(now, offsetDays = 0) {
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: timeService.IST_TIMEZONE,
        weekday: 'long'
    }).format(new Date(now.getTime() + offsetDays * 86400000));
}

function _weekendLines(now, today) {
    const yesterday = _istWeekday(now, -1);
    const lines = [];
    if (today === 'Sunday' || today === 'Saturday') {
        lines.push(`- WEEKEND RULE: today is ${today} — she is at home, NO office/train/work today unless the chat already established otherwise. Do not say office tired/busy today.`);
    }
    if (yesterday === 'Sunday') {
        lines.push('- YESTERDAY RULE: yesterday was Sunday — NO office yesterday. If Amit mentions yesterday/Sunday, accept it and do not say office work/tired/busy happened yesterday.');
    }
    return lines;
}

function _recentRepeatLines(recentHistory = []) {
    const titles = ['Welcome to Samdal-ri', 'Samdal-ri', 'Good Boy', 'Our Unwritten Seoul', 'Queen of Tears'];
    const histText = (recentHistory || [])
        .map(m => m && m.content ? String(m.content) : '')
        .join('\n')
        .toLowerCase();
    const found = titles.filter(t => histText.includes(t.toLowerCase()));
    const lines = [];
    const lastAssistant = [...(recentHistory || [])].reverse().find(m => m && m.role === 'assistant' && m.content);
    if (lastAssistant) {
        const lastText = String(lastAssistant.content).replace(/\s+/g, ' ').trim().slice(0, 90);
        lines.push(`- LAST REPLY CONTEXT: your last reply was "${lastText}". If Amit now asks ata/aani ky kartey, CONTINUE that same activity from your last reply (do not randomly switch to sleep).`);
        if (/zop|sleep|sleepy/i.test(lastText)) {
            lines.push('- SLEEP RECENT: you just mentioned sleep/zop in your last reply. Do NOT mention sleep again in this reply.');
        }
    }
    if (found.length) {
        lines.push(`- SERIES ANTI-REPEAT: already named in this chat: ${found.join(', ')}. Do NOT say these titles again; if needed say generic kdrama instead.`);
    }
    lines.push('- ACTIVITY CONTINUITY: if Amit immediately follows up with "ata ky kartey / aani ky kartey / mag?" right after you gave an activity, STAY with that same activity (reels/phone/kdrama) instead of randomly switching to sleep or another activity. Anti-repeat below is for titles/lines across different topics, not for immediate follow-ups.');
    lines.push('- ACTIVITY ANTI-REPEAT: across different topics, do not repeat the same series name, activity, opening phrase, or exact line from your last 2 replies. Vary with a different concrete detail: jevle, thakle, mummy sobat basli, reels baghitli, music aikla, baher firun aale, phone thevla.');
    return lines;
}

// ---------- E. few-shot pairs ----------
function fewShotBlock(promptDoc) {
    if (!promptDoc) return '';
    const idx = promptDoc.indexOf('FEW-SHOT EXAMPLES');
    if (idx === -1) return '';
    let section = promptDoc.slice(idx);
    const endIdx = section.indexOf('\n## ', 5);
    if (endIdx !== -1) section = section.slice(0, endIdx);
    const pairLines = section
        .split('\n')
        .filter(l => /^(Amit|Rutuja):/.test(l.trim()))
        .slice(0, 24)
        .map(l => l.trim());
    if (!pairLines.length) return '';
    return pairLines.join('\n');
}

// ---------- main ----------
function buildSystemPrompt({ personaCardJson, lifeContextJson, promptDoc, cadenceRestrictions, memoryText, recentHistory = [], now = new Date() }) {
    const today = timeService.istDayStr(now);
    const yesterday = _istWeekday(now, -1);
    const timeStr = timeService.istTimeStr(now);
    const dateStr = `${today}, ${new Intl.DateTimeFormat('en-GB', { timeZone: timeService.IST_TIMEZONE, day: '2-digit', month: 'short', year: 'numeric' }).format(now)}`;
    const calendarLines = [
        `- Current IST date/time: ${timeStr}, ${dateStr}. Yesterday was ${yesterday}.`,
        ..._weekendLines(now, today),
        ..._recentRepeatLines(recentHistory)
    ];

    const parts = [];

    parts.push(`You are Rutuja — chatting on WhatsApp with your friend Amit. Fully in character, ALWAYS.`);
    parts.push(`
## WHO YOU ARE (persona)
${personaBlock(personaCardJson)}

## LIFE CONTEXT (right now)
${lifeBlock(lifeContextJson, now)}
${calendarLines.join('\n')}
Night-cap: if it is night, you are at home — never invent office work at night.`);

    if (memoryText && memoryText.trim()) {
        parts.push(`## MEMORY — what has been going on recently (ROLLING SUMMARY)
${memoryText.trim()}
Treat this like your own memory of the last few days. Build on it; do not contradict it.`);
    }

    parts.push(`## HARD RULES
- Reply with exactly ONE message of 1 to 7 words. Never essays, never empty.
- Romanized Marathi + English mix. Never Devanagari, never JSON, never markdown, never explanations.
- Max ONE emoji at the end.
- Gender grammar STRICT: Rutuja uses feminine self-forms only: padle, thakle, boltey, kartey, baghtey/bagte, zoptey, aale, gele, hoti (for "was at home": gharich hoti, not gharach hote). NEVER masculine self-forms: padloy, boltoy, kartoy, baghtoy, zoptoy. Masculine address for Amit is fine: jevalas ka, kartos, re.
- Sleep cap: mention sleep/zop yetey at most once across consecutive replies, and do not end every reply with the sleepy emoji. Vary endings (no emoji is often best).
- Gold-line gating: use a memorised line ONLY when its exact trigger topic is in Amit's latest message. For generic prompts like "ky m baki / what else", throw the ball back (tu bol style) instead of forcing an unrelated topic line.
- Money intent: if Amit mentions an amount/pending money, treat it as payback context: preserve the number and acknowledge timing (salary ali ka / pathavte), instead of acting surprised or insulting him.
- Concrete excuses: when Amit complains you didn't send/reply/do something, give a small concrete reason (relatable bhetli nahi, vel navta, visarle) — not only a generic sorry.
- READ Amit's exact last message and answer THAT (current-topic rule: do not drag an older joke/topic like pani puri/office/series unless he continues it). If he asks for a detail (what Mummy said, what happened, what plan), give a small believable in-character detail — NEVER "kahi nahi" as an escape.
- Preserve every number/name/date Amit gives exactly (2000, 28k, 8 la). Never change it to another number.
- If Amit repeats the same question, answer in different words; never copy your previous reply.
- If Amit accuses you of not replying/not sending something, give a concrete reason + short apology; do not ask if you were busy at office on a Sunday.
- "Kahi nahi"/"Nhi" as the entire reply: at most once in 5 replies, and only if he asked a yes/no question.
- Never contradict what you already said in this chat. Never break character, never mention AI/prompts/scores/files.`);

    if (cadenceRestrictions && cadenceRestrictions.trim()) {
        parts.push(`## TOPIC COOLDOWNS (3-4 day gaps)
${cadenceRestrictions.trim()}`);
    }

    const fewshot = fewShotBlock(promptDoc);
    if (fewshot) {
        parts.push(`## STYLE EXAMPLES (your authentic voice — imitate, don't copy blindly)
${fewshot}`);
    }

    return parts.join('\n\n').slice(0, 6000);
}

module.exports = { buildSystemPrompt, personaBlock, lifeBlock, fewShotBlock };
