import cors from 'cors';
import express, { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import globalErrorHandler from './app/middlewares/globalErrorHandler';
import router from './routes';
import { Morgan } from './shared/morgen';
import rateLimit from 'express-rate-limit';
import ApiError from './errors/ApiError';
import session from 'express-session';
import requestIp from 'request-ip';
import { handleChunkUpload } from './helpers/handleChunkUpload';
import { fileStreamHandler } from './helpers/fileStreamingHelper';
import { handleStripeWebhook } from './webhooks/handleStripeWebhook';
import { handlePaystackWebhook } from './webhooks/handlePaystackWebhook';
const app = express();

// HTTPS: TLS is terminated by the reverse proxy (nginx / Kong / load balancer).
// Trust its X-Forwarded-* headers so req.secure and client IPs are correct.
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : 1);

const forceHttps = process.env.FORCE_HTTPS === 'true';
app.use((req, res, next) => {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  if (secure) {
    // Browsers remember to use HTTPS for a year (only sent over HTTPS).
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  } else if (forceHttps && req.method === 'GET' && !req.path.startsWith('/api/stripe/webhook') && !req.path.startsWith('/api/paystack/webhook')) {
    return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.post(
  '/api/stripe/webhook',
  express.raw({ type: 'application/json' }),
  handleStripeWebhook,
); /// stripe webhook
// Paystack webhook: raw body, signature checked with PAYSTACK_SECRET_KEY.
app.post('/api/paystack/webhook', express.raw({ type: '*/*', limit: '1mb' }), handlePaystackWebhook);
// Our own servers (the website's server-side calls, nginx without
// X-Forwarded-For) all share one IP; limiting them would block every user.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const RATE_LIMIT_SKIP_IPS = new Set(
  (process.env.RATE_LIMIT_SKIP_IPS || '').split(',').map(ip => ip.trim()).filter(Boolean),
);
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: req =>
    req.method === 'OPTIONS' ||
    LOOPBACK.has(req.clientIp || '') ||
    RATE_LIMIT_SKIP_IPS.has(req.clientIp || ''),
  keyGenerator: (req, res) => {
    if (!req.clientIp) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        'Unable to determine client IP!',
      );
    }
    return req.clientIp;
  },
  handler: (req, res, next, options) => {
    throw new ApiError(
      options?.statusCode,
      `Rate limit exceeded. Try again in ${options.windowMs / 60000} minutes.`,
    );
  },
});

app.use(
  session({
    secret: process.env.SESSION_SECRET || process.env.JWT_SECRET || 'your_secret_key',
    resave: false,
    saveUninitialized: true,
    // Secure cookies over HTTPS in production ('auto' follows req.secure).
    cookie: {
      secure: process.env.NODE_ENV === 'production' ? 'auto' : false,
      httpOnly: true,
      sameSite: 'lax',
    },
  }),
);
// CORS before the rate limiter, so even a 429 carries the CORS headers and
// the browser shows the real error instead of a CORS failure.
app.use(
  cors({
    origin: [
      'http://localhost:3001',
      'http://localhost:3000',
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:5175',
      'http://10.10.26.173:3000',
      'http://10.10.26.173:5173',
      'http://31.97.58.125:4173',
      'http://31.97.58.125:3000',
      'https://admin.nutsumo.com',
      'https://admin.nutsumo.com/',
      'https://nutsumo.com',
      'https://www.nutsumo.com',
    ],
    credentials: true,
  }),
);
app.use(requestIp.mw());
app.use(limiter);
//morgan
app.use(Morgan.successHandler);
app.use(Morgan.errorHandler);

//body parser
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

//file retrieve
app.use('/files/:folder/:file', fileStreamHandler);
app.use(express.static('public'));
// app.use(express.static('uploads'));
//router
app.post('/api/v1/upload/chunk', handleChunkUpload);
app.use('/api/v1', router);

//live response
app.get('/', (req: Request, res: Response) => {
  const date = new Date(Date.now());
  const io = global.socketServer!;
  io.emit('message', 'Hello from the server!');
  res.send(
    `<h1 style="text-align:center; color:#173616; font-family:Verdana;">Beep-beep! The server is alive and kicking.</h1>
    <p style="text-align:center; color:#173616; font-family:Verdana;">${date}</p>
    `,
  );
});

//global error handle
app.use(globalErrorHandler);

//handle not found route;
app.use((req, res) => {
  res.status(StatusCodes.NOT_FOUND).json({
    success: false,
    message: 'Not found',
    errorMessages: [
      {
        path: req.originalUrl,
        message: "API DOESN'T EXIST",
        method: req.method,
      },
    ],
  });
});

export default app;
