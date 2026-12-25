const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { isAdmin } = require('../utils/owner');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

// Verify the Bearer token and attach the current user to req.user.
async function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }

  let payload;
  try {
    payload = jwt.verify(token, SECRET);
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }

  // Only a bad token or a deleted user is a 401: the frontend drops the session on
  // one, so a database problem must not look like it.
  try {
    const user = await User.findById(payload.sub).lean();
    if (!user) {
      return res.status(401).json({ success: false, message: 'User not found' });
    }
    req.user = user;
  } catch (err) {
    console.error('Auth user lookup failed:', err.message);
    return res
      .status(503)
      .json({ success: false, message: 'The server is having trouble — please try again shortly' });
  }
  next();
}

// Allow only admins past this point.
function requireAdmin(req, res, next) {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ success: false, message: 'Admin access required' });
  }
  next();
}

module.exports = { authenticate, requireAdmin, SECRET };
