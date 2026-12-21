import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const manifest = resolve(process.argv[2] || 'screens.json');
const cases = JSON.parse(await readFile(manifest, 'utf8'));
assert(Array.isArray(cases) && cases.length, 'Provide at least one screenshot case.');
const gemini = process.env.GEMINI_API_KEY;
const openai = process.env.OPENAI_API_KEY;
assert(gemini && openai, 'Set GEMINI_API_KEY and OPENAI_API_KEY.');
const trials = Number(process.env.TRIALS ?? 100);
assert(Number.isSafeInteger(trials) && trials > 0, 'TRIALS must be a positive integer.');

const geminiModel = process.env.FLASH_LITE_MODEL || 'gemini-3.5-flash-lite';
const openaiModel = process.env.OPENAI_VISION_MODEL || 'gpt-5.4-mini';
const routes = [
  {
    name: geminiModel,
    url: 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(geminiModel) + ':generateContent',
    headers: { 'x-goog-api-key': gemini },
    body: (text, mime, data) => ({
      contents: [{ parts: [{ text }, { inlineData: { mimeType: mime, data } }] }],
      generationConfig: {
        maxOutputTokens: 64,
        thinkingConfig: geminiModel.startsWith('gemini-2.')
          ? { thinkingBudget: 0 }
          : { thinkingLevel: 'minimal' }
      }
    }),
    answer: response => response.candidates?.[0]?.content?.parts?.find(part => part.text)?.text
  },
  {
    name: openaiModel,
    url: 'https://api.openai.com/v1/responses',
    headers: { Authorization: 'Bearer ' + openai },
    body: (text, mime, data) => ({
      model: openaiModel, reasoning: { effort: 'none' }, max_output_tokens: 64,
      input: [{ role: 'user', content: [
        { type: 'input_text', text }, { type: 'input_image', image_url: 'data:' + mime + ';base64,' + data, detail: 'auto' }
      ] }]
    }),
    answer: response => response.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text
  }
];

for (const route of routes) route.results = [];
for (let i = 0; i < trials; i++) {
  const item = cases[i % cases.length];
  const expected = item.answer.trim().toLowerCase();
  for (const route of i % 2 ? [...routes].reverse() : routes) {
    const start = performance.now();
    let correct = false, failure = null;
    try {
      const path = resolve(dirname(manifest), item.image);
      const mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg';
      const data = (await readFile(path)).toString('base64');
      const response = await fetch(route.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...route.headers },
        body: JSON.stringify(route.body(item.question + '\nReturn only the answer, or unknown.', mime, data)),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) failure = 'HTTP ' + response.status;
      else {
        const answer = route.answer(await response.json())?.trim().toLowerCase();
        correct = answer === expected;
        if (!answer) failure = 'Empty answer';
      }
    } catch (error) { failure = error.name; }
    route.results.push({ elapsed: Math.round(performance.now() - start), correct, failure });
  }
}
for (const { name, results } of routes) {
  const times = results.map(result => result.elapsed).sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(JSON.stringify({
    model: name, trials, medianMs: times[Math.ceil(times.length / 2) - 1], p95Ms: p95,
    correct: results.filter(result => result.correct).length,
    correctWithin2s: results.filter(result => result.correct && result.elapsed <= 2000).length,
    failures: results.filter(result => result.failure).reduce((counts, result) => {
      counts[result.failure] = (counts[result.failure] || 0) + 1;
      return counts;
    }, {})
  }));
}
