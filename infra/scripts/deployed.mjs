// Works from the template of the server that is deployed right now, so a deploy from a machine
// without config.local.json (GitHub Actions, CloudShell) keeps every setting as it is.
//
//   node scripts/deployed.mjs config <deployed-template.json> <account-id> [region]
//     writes config.local.json with the settings the deployed stack was built with
//   node scripts/deployed.mjs changes <deployed-template.json> <new-template.json>
//     lists what a deploy would change: nothing, only the functions' code, or more than that
//
// Get the deployed template with:
//   aws cloudformation get-template --stack-name CeoAssistant --query TemplateBody --output json
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const [command, ...args] = process.argv.slice(2)
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const ofType = (template, type) => Object.values(template.Resources ?? {}).filter((r) => r.Type === type)
const fail = (message) => {
  console.error(message)
  process.exit(1)
}
// For the next steps of a GitHub Actions job (ignored anywhere else)
const output = (name, value) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
// The job's log is public: keep these out of it, whatever prints them later
const mask = (value) => process.env.GITHUB_ACTIONS && value && console.log(`::add-mask::${value}`)

if (command === 'config') {
  const [templateFile, account, region = 'us-east-2'] = args
  if (!templateFile || !/^\d{12}$/.test(account ?? '')) fail('Usage: node scripts/deployed.mjs config <deployed-template.json> <account-id> [region]')
  const file = new URL('../config.local.json', import.meta.url)
  if (existsSync(file)) fail('config.local.json already exists - not overwriting it.')
  const template = read(templateFile)

  const env = ofType(template, 'AWS::Lambda::Function')
    .map((f) => f.Properties?.Environment?.Variables)
    .find((v) => v?.AI_ROLE_ARN)
  const budget = ofType(template, 'AWS::Budgets::Budget')[0]?.Properties
  const api = ofType(template, 'AWS::ApiGatewayV2::Api')[0]?.Properties
  if (!env || !budget || !api) fail('This is not the template of a deployed CEO Assistant stack (function, budget or API missing).')

  const ai = { roleArn: env.AI_ROLE_ARN, externalId: env.AI_EXTERNAL_ID, voiceId: env.VOICE_ID, modelId: env.MODEL_ID }
  const missing = Object.entries(ai).filter(([, v]) => typeof v !== 'string' || !v).map(([k]) => k)
  if (missing.length) fail(`Missing in the deployed function: ${missing.join(', ')}`)
  if (env.TRANSCRIBE_VIA && env.TRANSCRIBE_VIA !== 'self') ai.transcribeVia = env.TRANSCRIBE_VIA

  const config = {
    account,
    region,
    alertEmail: budget.NotificationsWithSubscribers?.[0]?.Subscribers?.[0]?.Address,
    monthlyBudgetUsd: Number(budget.Budget?.BudgetLimit?.Amount),
    ai,
  }
  if (!config.alertEmail || !config.monthlyBudgetUsd) fail('Could not read the budget limit and alert email from the deployed stack.')
  if (env.MAIL_FROM) config.mail = { from: env.MAIL_FROM, replyTo: env.MAIL_REPLY_TO ?? '' }
  // Origins written out in full are the custom domains and their www (the AWS addresses are references)
  const hosts = (api.CorsConfiguration?.AllowOrigins ?? [])
    .filter((o) => typeof o === 'string' && o.startsWith('https://'))
    .map((o) => new URL(o).host)
  const domains = hosts.filter((h) => !(h.startsWith('www.') && hosts.includes(h.slice(4))))
  if (domains.length) config.domains = domains

  for (const secret of [account, ai.externalId, ai.roleArn, ai.roleArn.split(':')[4], config.alertEmail, config.mail?.from, config.mail?.from?.match(/<(.+)>/)?.[1], config.mail?.replyTo])
    mask(secret)
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  // Web hosting on CloudFront is a deploy-time switch, not a setting in the file
  const withSite = ofType(template, 'AWS::CloudFront::Distribution').length > 0
  output('cdk_args', withSite ? '-c withSite=true' : '')
  console.log(`Wrote config.local.json from the deployed stack (${domains.length} custom domain(s), mail ${config.mail ? 'on' : 'off'}${withSite ? ', CloudFront site on: deploy with -c withSite=true' : ''}).`)
} else if (command === 'changes') {
  const [deployedFile, nextFile] = args
  if (!deployedFile || !nextFile) fail('Usage: node scripts/deployed.mjs changes <deployed-template.json> <new-template.json>')
  const [deployed, next] = [read(deployedFile), read(nextFile)]
  const SKIP = 'AWS::CDK::Metadata' // changes with every CDK version, deploys nothing
  const body = (r) => r && { ...r, Metadata: undefined }
  const code = []
  const other = []
  for (const id of new Set([...Object.keys(deployed.Resources ?? {}), ...Object.keys(next.Resources ?? {})])) {
    const [was, now] = [deployed.Resources?.[id], next.Resources?.[id]]
    if ((was ?? now).Type === SKIP) continue
    if (!was) other.push(`+ ${id} (${now.Type}): new`)
    else if (!now) other.push(`- ${id} (${was.Type}): removed`)
    else if (!isDeepStrictEqual(body(was), body(now))) {
      const keys = [...new Set([...Object.keys(was.Properties ?? {}), ...Object.keys(now.Properties ?? {})])].filter(
        (k) => !isDeepStrictEqual(was.Properties?.[k], now.Properties?.[k])
      )
      const sameRest = isDeepStrictEqual({ ...body(was), Properties: undefined }, { ...body(now), Properties: undefined })
      const line = `~ ${id} (${now.Type}): ${keys.join(', ') || 'attributes'}`
      if (now.Type === 'AWS::Lambda::Function' && was.Type === now.Type && sameRest && keys.length === 1 && keys[0] === 'Code') code.push(line)
      else other.push(line)
    }
  }
  for (const part of ['Outputs', 'Parameters', 'Conditions', 'Mappings', 'Rules'])
    if (!isDeepStrictEqual(deployed[part] ?? {}, next[part] ?? {})) other.push(`~ ${part}`)

  const verdict = other.length ? 'infra' : code.length ? 'code' : 'none'
  console.log(
    verdict === 'none'
      ? 'The deployed server already matches this code: nothing to deploy.'
      : verdict === 'code'
        ? 'Only the code of the functions changes:'
        : 'More than the code of the functions changes:'
  )
  for (const line of [...other, ...code]) console.log('  ' + line)
  output('verdict', verdict)
} else fail('Usage: node scripts/deployed.mjs config|changes ...')
