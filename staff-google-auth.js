const { createHash, randomBytes } = require('node:crypto');

const STAFF_EMAIL = 'reveille.bubbletea@gmail.com';
const MANAGER_SESSION_MS = 15 * 60 * 1000;
const CALLBACK_PATH = '/manager/auth/google/callback';

const STAFF = {
    manager: { home: '/manager', sessionMs: MANAGER_SESSION_MS },
    kitchen: { home: '/kitchen', sessionMs: 12 * 60 * 60 * 1000 },
    cashier: { home: '/cashier', sessionMs: MANAGER_SESSION_MS }
};

function hasGoogleAccess(req, role) {
    return req.session?.[`${role}GoogleEmail`] === STAFF_EMAIL &&
        req.session[`${role}Until`] > Date.now();
}

const hasManagerAccess = req => hasGoogleAccess(req, 'manager');
const hasCashierAccess = req => hasGoogleAccess(req, 'cashier') || hasManagerAccess(req);
const hasKitchenAccess = req => hasGoogleAccess(req, 'kitchen') || hasManagerAccess(req);

function registerStaffGoogleAuth(app, { appOrigin, clientId, clientSecret, limitStaffLogin, logout }) {
    const redirectUri = appOrigin + CALLBACK_PATH;
    const configured = Boolean(clientId && clientSecret);

    const renderLogin = (res, role, status = 200, loginError = null) =>
        res.status(status).render(role === 'cashier' ? 'cashier-login' : role, {
            [`${role}Unlocked`]: false,
            loginError,
            googleConfigured: configured
        });

    for (const [role, { home }] of Object.entries(STAFF)) {
        const hasAccess = req => hasGoogleAccess(req, role) || hasManagerAccess(req);

        app.get(`${home}/login`, (req, res) => {
            if (hasAccess(req)) return res.redirect(303, home);
            if (!configured) return renderLogin(res, role, 503, 'Google sign-in is unavailable.');
            return renderLogin(res, role);
        });

        app.post(`${home}/auth/google`, limitStaffLogin(), (req, res, next) => {
            if (!configured) return renderLogin(res, role, 503, 'Google sign-in is unavailable.');
            if (hasAccess(req)) return res.redirect(303, home);

            const state = randomBytes(32).toString('base64url');
            const verifier = randomBytes(32).toString('base64url');
            req.session.staffOAuth = { role, state, verifier, expiresAt: Date.now() + 10 * 60 * 1000 };

            const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
            authorizationUrl.search = new URLSearchParams({
                client_id: clientId,
                redirect_uri: redirectUri,
                response_type: 'code',
                scope: 'openid email',
                state,
                code_challenge: createHash('sha256').update(verifier).digest('base64url'),
                code_challenge_method: 'S256',
                prompt: 'select_account'
            });

            req.session.save(err => {
                if (err) return next(err);
                return res.redirect(303, authorizationUrl.toString());
            });
        });

        app.post(`${home}/logout`, logout(`${home}/login`));
    }

    app.get(CALLBACK_PATH, async (req, res, next) => {
        res.set('Referrer-Policy', 'no-referrer');
        const attempt = req.session.staffOAuth;
        const role = Object.hasOwn(STAFF, attempt?.role) ? attempt.role : 'manager';
        const { home, sessionMs } = STAFF[role];

        if (!configured) return renderLogin(res, role, 503, 'Google sign-in is unavailable.');
        if (!attempt || attempt.state !== req.query.state || attempt.expiresAt <= Date.now()) {
            return renderLogin(res, role, 400, 'This sign-in request expired or is invalid. Start again.');
        }

        delete req.session.staffOAuth;
        await new Promise((resolve, reject) => {
            req.session.save(err => err ? reject(err) : resolve());
        });

        if (req.query.error || typeof req.query.code !== 'string' || !req.query.code) {
            return renderLogin(res, role, 400, 'Google sign-in was cancelled or did not complete.');
        }

        let profile;
        try {
            const response = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST',
                body: new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    redirect_uri: redirectUri,
                    grant_type: 'authorization_code',
                    code: req.query.code,
                    code_verifier: attempt.verifier
                }),
                redirect: 'error',
                signal: AbortSignal.timeout(8000)
            });

            if (!response.ok) throw new Error('Google token exchange failed');
            const { access_token: token } = await response.json();
            if (typeof token !== 'string' || !token) throw new Error('Missing Google access token');

            const userInfo = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
                headers: { Authorization: 'Bearer ' + token },
                redirect: 'error',
                signal: AbortSignal.timeout(8000)
            });

            if (!userInfo.ok) throw new Error('Google user info request failed');
            profile = await userInfo.json();
        } catch {
            return renderLogin(res, role, 502, 'Google sign-in failed. Try again.');
        }

        if (profile?.email_verified !== true || profile.email !== STAFF_EMAIL) {
            return renderLogin(res, role, 403, 'This Google account is not authorized for staff access.');
        }

        req.session.regenerate(err => {
            if (err) return next(err);
            req.session[`${role}GoogleEmail`] = STAFF_EMAIL;
            req.session[`${role}Until`] = Date.now() + sessionMs;
            req.session.cookie.maxAge = sessionMs;

            req.session.save(saveErr => {
                if (saveErr) return next(saveErr);
                return res.redirect(303, home);
            });
        });
    });
}

module.exports = { hasManagerAccess, hasKitchenAccess, hasCashierAccess, MANAGER_SESSION_MS, registerStaffGoogleAuth };