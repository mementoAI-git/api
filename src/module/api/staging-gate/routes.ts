import {NextFunction, Request, Response, Router, type IRouter} from 'express';
import rateLimiter from '../../../middleware/rate-limiter';
import {renderGatePage} from './page';
import {
  GATE_COOKIE,
  GATE_PASS_TTL_MS,
  gatePassword,
  passwordMatches,
  readCookie,
  safeNextPath,
  signGatePass,
  verifyGatePass,
} from './service';

const router: IRouter = Router();

/** Outside staging, or with no password set, the gate doesn't exist. */
function gateOn(_req: Request, _res: Response, next: NextFunction) {
  if (gatePassword()) next();
  else next('router');
}

function sendPage(res: Response, next: string, error?: string) {
  res
    .status(401)
    .set('Cache-Control', 'no-store')
    .type('html')
    .send(renderGatePage({next, error}));
}

// nginx auth_request: 204 lets the page through, 401 shows the gate.
router.get('/check', gateOn, (req, res) => {
  const pass = readCookie(req.headers.cookie, GATE_COOKIE);
  res.set('Cache-Control', 'no-store');
  res.sendStatus(verifyGatePass(pass, gatePassword()!) ? 204 : 401);
});

// Shown by nginx in place of any page the visitor can't open yet.
router.get('/', gateOn, (req, res) => {
  sendPage(res, safeNextPath(req.header('x-original-uri')));
});

router.post(
  '/',
  gateOn,
  rateLimiter(15, 10, 'rl:staging-gate:'),
  (req, res) => {
    const password = gatePassword()!;
    const next = safeNextPath(req.body?.next);
    if (!passwordMatches(req.body?.password, password)) {
      sendPage(res, next, 'That password didn’t work. Please try again.');
      return;
    }
    res.cookie(GATE_COOKIE, signGatePass(password), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: GATE_PASS_TTL_MS,
    });
    res.redirect(303, next);
  },
);

export default router;
