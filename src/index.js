export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({
        service: "PATWIN AI",
        status: "online",
        frontend: "connected",
        marketDataWorker: "https://patwinai.simoneric579.workers.dev"
      });
    }
    return env.ASSETS.fetch(request);
  }
};
