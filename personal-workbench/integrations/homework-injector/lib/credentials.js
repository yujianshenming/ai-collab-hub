// credentials.js — 从 cookie.txt / jwt.txt 解析用户与请求所需参数
const fs = require('fs');
const path = require('path');

function parseCookies(cookieStr) {
  const map = {};
  cookieStr.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) map[part.substring(0, idx).trim()] = part.substring(idx + 1).trim();
  });
  return map;
}

function base64urlDecode(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  return Buffer.from(b64 + pad, 'base64').toString('utf8');
}

/**
 * 从 cookie 与 jwt 文件中解析请求所需参数。
 * @param {string} cookieFile
 * @param {string} [jwtFile]
 * @returns {{cookieStr:string, cookies:object, userNid:string, schoolId:string, avatar:string, realName:string, userIdNum:string}}
 */
function parseCredentials(cookieFile, jwtFile) {
  const cookieStr = fs.readFileSync(cookieFile, 'utf8').trim();
  const cookies = parseCookies(cookieStr);

  let userNid = '';
  let schoolId = '';
  let avatar = '';
  let realName = '';
  let userIdNum = '';

  // 从 JWT（ai-poly 或单独 jwt 文件）解析 userNid
  const jwtRaw = jwtFile && fs.existsSync(jwtFile) ? fs.readFileSync(jwtFile, 'utf8').trim() : (cookies['ai-poly'] || '');
  if (jwtRaw) {
    const parts = jwtRaw.split('.');
    if (parts.length === 3) {
      try {
        const payload = JSON.parse(base64urlDecode(parts[1]));
        userNid = payload.userNid || payload.loginId || payload.nid || '';
        if (payload.uid) userIdNum = String(payload.uid);
      } catch (e) { /* ignore */ }
    }
  }

  // 从 AI-POLY-UINFO cookie 解析学校与头像
  try {
    const uinfo = JSON.parse(decodeURIComponent(cookies['AI-POLY-UINFO'] || '{}'));
    userNid = userNid || uinfo.nid || '';
    schoolId = uinfo.schoolId ? String(uinfo.schoolId) : '';
    avatar = uinfo.avatar || uinfo.headPicUrl || '';
    realName = uinfo.realName || '';
    userIdNum = userIdNum || (uinfo.userId != null ? String(uinfo.userId) : '');
  } catch (e) { /* ignore */ }

  return { cookieStr, cookies, userNid, schoolId, avatar, realName, userIdNum };
}

module.exports = { parseCredentials, parseCookies, base64urlDecode };
