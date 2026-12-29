
import 'dotenv/config';

const apiKey = process.env.OPENROUTER_API_KEY;

if (!apiKey) {
  throw new Error('OPENROUTER_API_KEY is missing from .env');
}

console.time('OpenRouter response time');

try {
  const response = await fetch(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: process.env.OPENROUTER_MODEL,
        messages: [
          {
            role: 'user',
            content: 'Return {"status":"ok"} as JSON.'
          }
        ],
        response_format: { type: 'json_object' }
      }),
      signal: AbortSignal.timeout(30000)
    }
  );

  console.log('HTTP status:', response.status);
  console.log('Response:', await response.text());

} catch (error) {
  console.error('Request failed:', error.name, error.message);
} finally {
  console.timeEnd('OpenRouter response time');
}
