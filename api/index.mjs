import account from '../server/account-api.js';

export default {
  async fetch(request) {
    try {
      return await account.createHandler(account.getConfig(process.env))(request);
    } catch {
      console.error('Account service configuration is incomplete or invalid');
      return new Response(JSON.stringify({ error: 'Account service is not configured' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
      });
    }
  }
};
