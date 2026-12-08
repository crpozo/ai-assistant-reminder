import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { CeoAssistantStack } from '../lib/ceo-assistant-stack'

// Account-specific settings live in config.local.json (not in Git). Copy config.example.json to start.
interface Config {
  account: string
  region: string
  alertEmail: string
  monthlyBudgetUsd: number
  ai: { roleArn: string; externalId: string; voiceId: string; modelId: string; transcribeVia?: 'self' | 'ai' }
  githubRepo?: string
  githubOidcProviderArn?: string
}
const configFile = join(__dirname, '..', 'config.local.json')
let config: Config
try {
  config = JSON.parse(readFileSync(configFile, 'utf8'))
} catch {
  throw new Error(`Missing ${configFile}: copy config.example.json to config.local.json and fill it in`)
}

const app = new cdk.App()

new CeoAssistantStack(app, 'CeoAssistant', {
  // The org SCP only allows full service use in us-east-2.
  env: { account: config.account, region: config.region },
  description: 'CEO Assistant: web app hosting, API, auth and data',
  alertEmail: config.alertEmail,
  // Includes the Business Support+ charge while it lasts; lower once support is back to Basic.
  monthlyBudgetUsd: config.monthlyBudgetUsd,
  // CloudFront needs AWS account verification; deploy with -c withSite=true once approved.
  withSite: String(app.node.tryGetContext('withSite')) === 'true',
  // Bedrock and Polly are borrowed from another account (role + external ID) until this
  // account gets Bedrock access. Nova 2 Lite answers in ~1.2 s; the Lambda falls back to Ergo.
  ai: config.ai,
  // GitHub Actions publishes the web app from this repository's main branch.
  githubRepo: config.githubRepo ?? 'crpozo/ai-assistant-reminder',
  githubOidcProviderArn: config.githubOidcProviderArn,
})

cdk.Tags.of(app).add('project', 'ceo-assistant')
