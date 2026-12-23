import * as path from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2'
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers'
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations'
import * as amplify from 'aws-cdk-lib/aws-amplify'
import * as budgets from 'aws-cdk-lib/aws-budgets'
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront'
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins'
import * as cognito from 'aws-cdk-lib/aws-cognito'
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as kms from 'aws-cdk-lib/aws-kms'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment'

export interface CeoAssistantStackProps extends cdk.StackProps {
  /** Email that receives budget alerts. */
  alertEmail: string
  /** Monthly cost alert threshold in USD for the whole account. */
  monthlyBudgetUsd: number
  /**
   * Host the web app on S3 + CloudFront. Off until AWS verifies the account
   * (unverified accounts can't create CloudFront distributions).
   */
  withSite?: boolean
  /**
   * Bedrock (Amazon Ergo) and Polly are borrowed from another account through this role
   * until this account gets Bedrock access.
   */
  ai: { roleArn: string; externalId: string; voiceId: string; modelId: string; transcribeVia?: 'self' | 'ai' }
  /** Sender for emails the user confirms in the app (an SES-verified address); empty = email off */
  mail?: { from?: string; replyTo?: string }
  /** Custom domains of the web app ("example.com"): the API accepts calls from them and their www */
  domains?: string[]
}

/** Prefix for SSM parameters holding third-party API keys (SecureString, created by hand). */
const PARAM_PREFIX = '/ceo-assistant/'

export class CeoAssistantStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: CeoAssistantStackProps) {
    super(scope, id, props)

    // ---------- Data: one on-demand table, items keyed by user ----------
    const table = new dynamodb.TableV2(this, 'Data', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'ttl', // sign-in codes and sessions clear themselves
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
      removalPolicy: cdk.RemovalPolicy.RETAIN, // keep user data if the stack is deleted
    })

    // ---------- Auth: invite-only user pool ----------
    const userPool = new cognito.UserPool(this, 'Users', {
      userPoolName: 'ceo-assistant-users',
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: { minLength: 12, requireSymbols: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    })
    const webClient = userPool.addClient('WebClient', {
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
    })

    // ---------- Frontend hosting (optional): private bucket behind CloudFront ----------
    const site = props.withSite ? this.createSite() : undefined
    const siteUrl = site ? `https://${site.distribution.distributionDomainName}` : undefined

    // ---------- Frontend hosting: Amplify Hosting (manual deploys, no Git) ----------
    // Works on unverified accounts; files are uploaded by scripts/publish-web.sh.
    const webApp = new amplify.CfnApp(this, 'WebApp', {
      name: 'ceo-assistant',
      description: 'CEO Assistant web app',
      platform: 'WEB',
      // Single-page app: any path that isn't a file serves index.html
      customRules: [{ source: '/<*>', target: '/index.html', status: '404-200' }],
    })
    const webBranch = new amplify.CfnBranch(this, 'WebMain', {
      appId: webApp.attrAppId,
      branchName: 'main',
      stage: 'PRODUCTION',
    })
    const amplifyUrl = `https://${webBranch.branchName}.${webApp.attrDefaultDomain}`

    // ---------- API: one Lambda behind an HTTP API with a Cognito JWT authorizer ----------
    const apiFn = new NodejsFunction(this, 'ApiFn', {
      entry: path.join(__dirname, '../lambda/api.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(25),
      environment: {
        TABLE_NAME: table.tableName,
        PARAM_PREFIX,
        AI_ROLE_ARN: props.ai.roleArn,
        AI_EXTERNAL_ID: props.ai.externalId,
        VOICE_ID: props.ai.voiceId,
        MODEL_ID: props.ai.modelId,
        MAIL_FROM: props.mail?.from ?? '',
        MAIL_REPLY_TO: props.mail?.replyTo ?? '',
      },
      logGroup: new logs.LogGroup(this, 'ApiLogs', {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      bundling: { minify: true, sourceMap: false, externalModules: ['@aws-sdk/*'] },
    })
    table.grantReadWriteData(apiFn)
    // Read third-party API keys (speech-to-text) stored as SecureString parameters
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath'],
        resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter${PARAM_PREFIX}*`],
      })
    )
    // Emails the user confirmed in the app (SES; in sandbox only verified addresses receive them)
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`, `arn:aws:ses:${this.region}:${this.account}:configuration-set/*`],
      })
    )
    // Reminders by email: a one-time schedule per reminder calls this function at the reminder's time
    const schedulerRole = new iam.Role(this, 'ReminderSchedulerRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    })
    schedulerRole.addToPolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [apiFn.functionArn] }))
    apiFn.addEnvironment('SCHEDULER_ROLE_ARN', schedulerRole.roleArn)
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule'],
        resources: [`arn:aws:scheduler:${this.region}:${this.account}:schedule/default/pamina-*`],
      })
    )
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['iam:PassRole'], resources: [schedulerRole.roleArn] }))
    // Google sign-in: her Google refresh token is encrypted with this key before it is stored in the table.
    // The OAuth client id and secret are SecureString parameters (google-client-id, google-client-secret).
    const googleKey = new kms.Key(this, 'GoogleTokenKey', {
      description: 'Encrypts Google refresh tokens of the CEO Assistant',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    })
    googleKey.grantEncryptDecrypt(apiFn)
    apiFn.addEnvironment('GOOGLE_KEY_ARN', googleKey.keyArn)
    // Borrow Bedrock + Polly from the AI account
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['sts:AssumeRole'], resources: [props.ai.roleArn] }))
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['kms:Decrypt'],
        resources: ['*'],
        conditions: { StringEquals: { 'kms:ViaService': `ssm.${this.region}.amazonaws.com` } },
      })
    )

    // Where the web app runs: the API accepts calls from these, and Google sign-in only returns to them
    const webOrigins = [
      amplifyUrl,
      ...(siteUrl ? [siteUrl] : []),
      ...(props.domains ?? []).flatMap((d) => [`https://${d}`, `https://www.${d}`]),
      'http://localhost:5173',
    ]
    apiFn.addEnvironment('WEB_ORIGINS', webOrigins.join(','))
    // Google's sign-in page names the site she is returned to: her own domain when there is one
    if (props.domains?.length) apiFn.addEnvironment('SIGN_IN_DOMAIN', props.domains[0])

    const httpApi = new apigw.HttpApi(this, 'Api', {
      apiName: 'ceo-assistant-api',
      corsPreflight: {
        allowOrigins: webOrigins,
        allowMethods: [
          apigw.CorsHttpMethod.GET,
          apigw.CorsHttpMethod.POST,
          apigw.CorsHttpMethod.PATCH,
          apigw.CorsHttpMethod.DELETE,
          apigw.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: cdk.Duration.hours(1),
      },
    })
    // Keep a runaway client from running up costs
    const stage = httpApi.defaultStage?.node.defaultChild as apigw.CfnStage
    stage.defaultRouteSettings = { throttlingBurstLimit: 20, throttlingRateLimit: 10 }
    // /chat is public for the demo and calls paid models: keep it tight
    stage.routeSettings = {
      // (one answer is two calls: asking, then committing it once it is about to be said)
      'POST /chat': { ThrottlingBurstLimit: 10, ThrottlingRateLimit: 2 },
      'POST /listen': { ThrottlingBurstLimit: 5, ThrottlingRateLimit: 1 },
      'POST /email': { ThrottlingBurstLimit: 2, ThrottlingRateLimit: 0.2 },
      'DELETE /reminder-email/{id}': { ThrottlingBurstLimit: 2, ThrottlingRateLimit: 0.5 },
    } // raw JSON: PascalCase

    const authorizer = new HttpJwtAuthorizer(
      'CognitoAuthorizer',
      `https://cognito-idp.${this.region}.amazonaws.com/${userPool.userPoolId}`,
      { jwtAudience: [webClient.userPoolClientId] }
    )
    const integration = new HttpLambdaIntegration('ApiIntegration', apiFn)

    httpApi.addRoutes({ path: '/health', methods: [apigw.HttpMethod.GET], integration })
    const chatRoutes = httpApi.addRoutes({ path: '/chat', methods: [apigw.HttpMethod.POST], integration })
    // Route settings need the route to exist first
    const listenRoutes = httpApi.addRoutes({ path: '/listen', methods: [apigw.HttpMethod.POST], integration })
    const emailRoutes = httpApi.addRoutes({ path: '/email', methods: [apigw.HttpMethod.POST], integration })
    const cancelRoutes = httpApi.addRoutes({ path: '/reminder-email/{id}', methods: [apigw.HttpMethod.DELETE], integration })
    ;[...chatRoutes, ...listenRoutes, ...emailRoutes, ...cancelRoutes].forEach((r) => stage.node.addDependency(r))
    // Google sign-in and her Google Calendar: the function checks the app's own session token
    httpApi.addRoutes({ path: '/google/start', methods: [apigw.HttpMethod.GET], integration })
    httpApi.addRoutes({ path: '/google/callback', methods: [apigw.HttpMethod.GET], integration })
    httpApi.addRoutes({ path: '/google/session', methods: [apigw.HttpMethod.POST], integration })
    httpApi.addRoutes({ path: '/google/connect', methods: [apigw.HttpMethod.POST, apigw.HttpMethod.DELETE], integration })
    httpApi.addRoutes({ path: '/google/signout', methods: [apigw.HttpMethod.POST], integration })
    httpApi.addRoutes({ path: '/apple/start', methods: [apigw.HttpMethod.GET], integration })
    httpApi.addRoutes({ path: '/apple/callback', methods: [apigw.HttpMethod.POST], integration })
    httpApi.addRoutes({ path: '/apple/native', methods: [apigw.HttpMethod.POST], integration })
    httpApi.addRoutes({ path: '/me', methods: [apigw.HttpMethod.GET, apigw.HttpMethod.DELETE], integration })
    // Her tasks, reminders, names and notes, the same on every device (kept per Google account)
    httpApi.addRoutes({ path: '/data', methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST], integration })
    // The phones that get her reminders as notifications
    httpApi.addRoutes({ path: '/devices', methods: [apigw.HttpMethod.POST, apigw.HttpMethod.DELETE], integration })
    httpApi.addRoutes({ path: '/calendar/events', methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST], integration })
    httpApi.addRoutes({ path: '/calendar/events/{id}', methods: [apigw.HttpMethod.DELETE], integration })
    httpApi.addRoutes({ path: '/tasks', methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST], integration, authorizer })
    httpApi.addRoutes({
      path: '/tasks/{id}',
      methods: [apigw.HttpMethod.PATCH, apigw.HttpMethod.DELETE],
      integration,
      authorizer,
    })

    // ---------- Publish the built frontend plus a runtime config file ----------
    if (site) {
      new s3deploy.BucketDeployment(this, 'DeploySite', {
        sources: [
          s3deploy.Source.asset(path.join(__dirname, '../../dist')),
          s3deploy.Source.jsonData('config.json', {
            region: this.region,
            apiUrl: httpApi.apiEndpoint,
            userPoolId: userPool.userPoolId,
            userPoolClientId: webClient.userPoolClientId,
          }),
        ],
        destinationBucket: site.bucket,
        distribution: site.distribution,
        distributionPaths: ['/*'],
      })
    }

    // ---------- Cost guardrail (whole account) ----------
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'ceo-assistant-monthly',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.monthlyBudgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 80, thresholdType: 'PERCENTAGE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        },
        {
          notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 100, thresholdType: 'PERCENTAGE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        },
      ],
    })

    // ---------- Outputs ----------
    new cdk.CfnOutput(this, 'AmplifyUrl', { value: amplifyUrl })
    new cdk.CfnOutput(this, 'AmplifyAppId', { value: webApp.attrAppId })
    if (siteUrl) new cdk.CfnOutput(this, 'SiteUrl', { value: siteUrl })
    new cdk.CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint })
    new cdk.CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId })
    new cdk.CfnOutput(this, 'UserPoolClientId', { value: webClient.userPoolClientId })
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName })
    new cdk.CfnOutput(this, 'ParamPrefix', { value: PARAM_PREFIX })
  }

  /** Private S3 bucket served through CloudFront with Origin Access Control. */
  private createSite() {
    const bucket = new s3.Bucket(this, 'Site', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    })
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'CEO Assistant web app',
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        compress: true,
      },
      // Single-page app: unknown paths serve index.html
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: cdk.Duration.minutes(5) },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: cdk.Duration.minutes(5) },
      ],
    })
    return { bucket, distribution }
  }
}
