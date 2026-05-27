const express = require('express');
const cors = require('cors');
const puppeteer = require('puppeteer');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

let browser;

// Inicializa uma única instância do Puppeteer no início do servidor
async function initBrowser() {
  console.log('Iniciando navegador Puppeteer em segundo plano (headless)...');
  browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  console.log('Navegador Puppeteer inicializado com sucesso.');
}

// Helper para realizar a busca simulando interação do usuário para contornar o Cloudflare
async function pesquisarMedicamento(nome) {
  let page;
  try {
    page = await browser.newPage();
    // Configura um User-Agent de navegador moderno
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");

    // Navega ao portal do bulário
    await page.goto('https://consultas.anvisa.gov.br/#/bulario/', {
      waitUntil: 'networkidle2',
      timeout: 30000
    });

    // Aguarda o campo de pesquisa estar visível
    await page.waitForSelector('input[ng-model="filter"]', { timeout: 10000 });

    // Cria a Promise para capturar a resposta interceptada do endpoint de busca da ANVISA
    const apiResponsePromise = new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error('Tempo limite esgotado ao aguardar resposta da ANVISA.'));
      }, 15000);

      page.on('response', async (response) => {
        const url = response.url();
        // Identifica a requisição interna de busca de bulas
        if (url.includes('/api/consulta/bulario') && url.includes('nomeProduto')) {
          clearTimeout(timeoutId);
          try {
            const status = response.status();
            if (status === 200) {
              const json = await response.json();
              resolve(json);
            } else {
              const text = await response.text();
              reject(new Error(`Erro da ANVISA (Status ${status}): ${text.substring(0, 200)}`));
            }
          } catch (e) {
            reject(e);
          }
        }
      });
    });

    // Digita o nome do medicamento no input
    await page.type('input[ng-model="filter"]', nome, { delay: 50 });

    // Envia o formulário clicando no botão submit
    await page.click('input[type="submit"]');

    // Aguarda e retorna o JSON interceptado da resposta
    const resultado = await apiResponsePromise;
    return resultado;

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
}

// Helper para obter o PDF da bula diretamente através do contexto do navegador
async function obterPdfBula(idBulaProtegida) {
  let page;
  try {
    page = await browser.newPage();
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");

    // Navega ao portal para carregar cookies válidos da sessão
    await page.goto('https://consultas.anvisa.gov.br/#/bulario/', {
      waitUntil: 'networkidle2',
      timeout: 30000
    });

    const url = `https://consultas.anvisa.gov.br/api/consulta/medicamentos/arquivo/bula/parecer/${idBulaProtegida}/?Authorization=`;

    // Efetua a requisição fetch do PDF e converte para base64 dentro do navegador (mesma origem)
    const base64Pdf = await page.evaluate(async (pdfUrl) => {
      const res = await fetch(pdfUrl);
      if (!res.ok) throw new Error(`Download do PDF falhou com status: ${res.status}`);
      const buffer = await res.arrayBuffer();
      
      let binary = '';
      const bytes = new Uint8Array(buffer);
      const len = bytes.byteLength;
      for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      return window.btoa(binary);
    }, url);

    return Buffer.from(base64Pdf, 'base64');

  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
}

// --- ROTAS DO SERVIDOR ---

// Rota inicial / Documentação
app.get('/', (req, res) => {
  res.json({
    message: 'API Anvisa Service rodando com sucesso com contorno de Cloudflare via Puppeteer!',
    endpoints: {
      buscarPorPath: '/buscar/{nome}',
      buscarPorQuery: '/api/pesquisar?nome={nome}',
      visualizarPdf: '/api/bula/{idBulaProtegida}/pdf',
      obterLinkPdfDirect: '/api/bula/{idBulaProtegida}'
    }
  });
});

// Endpoint 1: Rota usada em seu script original (/buscar/:nome)
app.get('/buscar/:nome', async (req, res) => {
  const { nome } = req.params;
  try {
    console.log(`Buscando medicamento: ${nome} (via /buscar/:nome)`);
    const resultado = await pesquisarMedicamento(nome);
    res.json(resultado);
  } catch (error) {
    res.status(500).json({ erro: 'Erro ao buscar medicamento.', detalhes: error.message });
  }
});

// Endpoint 2: Rota por query (/api/pesquisar?nome=...)
app.get('/api/pesquisar', async (req, res) => {
  const { nome } = req.query;
  if (!nome) {
    return res.status(400).json({ erro: 'O parâmetro "nome" é obrigatório.' });
  }
  try {
    console.log(`Buscando medicamento: ${nome} (via /api/pesquisar)`);
    const resultado = await pesquisarMedicamento(nome);
    res.json(resultado);
  } catch (error) {
    res.status(500).json({ erro: 'Erro ao pesquisar medicamento.', detalhes: error.message });
  }
});

// Endpoint 3: Obter URL da bula (apenas constrói a URL oficial que o usuário final pode abrir)
app.get('/api/bula/:idBulaProtegida', (req, res) => {
  const { idBulaProtegida } = req.params;
  const url = `https://consultas.anvisa.gov.br/api/consulta/medicamentos/arquivo/bula/parecer/${idBulaProtegida}/?Authorization=`;
  res.json({ url });
});

// Endpoint 4: Servir/Baixar o arquivo PDF da bula contornando o Cloudflare
app.get('/api/bula/:idBulaProtegida/pdf', async (req, res) => {
  const { idBulaProtegida } = req.params;
  try {
    console.log(`Baixando PDF da bula: ${idBulaProtegida}`);
    const pdfBuffer = await obterPdfBula(idBulaProtegida);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="bula-${idBulaProtegida}.pdf"`);
    res.send(pdfBuffer);
  } catch (error) {
    res.status(500).json({ erro: 'Erro ao baixar arquivo PDF da bula.', detalhes: error.message });
  }
});

// Inicialização segura
initBrowser().then(() => {
  app.listen(PORT, () => {
    console.log(`\n==================================================`);
    console.log(`Servidor rodando com sucesso na porta ${PORT}`);
    console.log(`Acesse localmente: http://localhost:${PORT}/`);
    console.log(`Para buscar dipirona: http://localhost:${PORT}/buscar/dipirona`);
    console.log(`==================================================\n`);
  });
}).catch(err => {
  console.error('Erro crítico ao inicializar o navegador:', err);
  process.exit(1);
});
