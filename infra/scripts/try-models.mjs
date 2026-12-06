// Times a short reply from each model through the cross-account AI role.
// Usage (from infra/, with the role's credentials in AWS_* env vars): node scripts/try-models.mjs [modelId ...]
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime'

const models = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['us.amazon.nova-micro-v1:0', 'us.amazon.nova-lite-v1:0', 'us.amazon.nova-2-lite-v1:0', 'us.amazon.ergo-1.0']

// Credentials of the AI role come from the environment (see the README)
const br = new BedrockRuntimeClient({ region: 'us-east-2' })

const system = [{ text: 'You are a CEO voice assistant. Reply in 1-3 short spoken sentences. Use only the context.' }]
const message = 'Context:\nToday: 10:00-11:00 Board prep. Open tasks: Sign the vendor contract (high, due today).\n\nQuestion: What do I have today?'

for (const modelId of models) {
  for (let run = 1; run <= 2; run++) {
    const t = Date.now()
    try {
      const res = await br.send(
        new ConverseCommand({
          modelId,
          system,
          messages: [{ role: 'user', content: [{ text: message }] }],
          inferenceConfig: { maxTokens: modelId.includes('ergo') ? 1500 : 300 },
        })
      )
      const text = res.output.message.content.map((b) => b.text ?? '').join('').trim()
      console.log(`${modelId} run ${run}: ${Date.now() - t} ms — ${text}`)
    } catch (e) {
      console.log(`${modelId}: ${e.name} — ${e.message.slice(0, 160)}`)
      break
    }
  }
}
