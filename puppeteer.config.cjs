const { join } = require('path');

/**
 * @type {import("puppeteer").Configuration}
 */
module.exports = {
  // Configura a pasta de cache do Puppeteer para dentro da pasta do projeto.
  // Isso garante que o Chromium baixado durante o "npm install" seja empacotado 
  // e levado para o ambiente de execução do Render.
  cacheDirectory: join(__dirname, '.cache', 'puppeteer'),
};
