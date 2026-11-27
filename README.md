# 🛒 Magento 2 Abandoned Cart Recovery Service

![Node.js Version](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen)
![TypeScript](https://img.shields.io/badge/typescript-%23007ACC.svg?style=flat&logo=typescript&logoColor=white)
![Magento 2](https://img.shields.io/badge/magento-%23EE672F.svg?style=flat&logo=magento&logoColor=white)
![MySql](https://img.shields.io/badge/mySql-%2393ee2F.svg?style=flat&logo=mySql&logoColor=white&colorB=13adc7)

## 🎯 Propósito e Valor de Negócio

Este serviço é uma solução de automação focada no aumento da taxa de conversão (CRO) para lojas Magento 2. O sistema monitora carrinhos que não foram convertidos em pedidos e dispara notificações para a equipe de vendas.

**O impacto direto:** Redução do _churn_ no checkout e capacitação do time de vendas para uma abordagem consultiva e proativa no momento em que a intenção de compra do cliente ainda está quente.

---

## 🏗️ Fluxo de Arquitetura

O serviço opera de forma desacoplada do core do Magento para garantir performance e estabilidade da loja:

1.  **Ingestão de Dados:** O sistema utiliza uma rotina de **Polling (Cron Job)** via API REST do Magento 2, consultando o endpoint `GET /V1/carts/search` com filtros de data e status.
2.  **Processamento:** Os dados são filtrados para identificar carrinhos com mais de _X_ (definifo no env) minutos de inatividade, evitando falsos positivos de clientes que ainda estão navegando.
3.  **Deduplicação:** Verificação se o vendedor já recebeu uma notificação recente para evitar spam.

---

## ⚙️ Pré-requisitos

- **Runtime:** Docker (a imagem usa `node:22-alpine`). Para rodar localmente sem Docker: Node.js v22 ou superior.
- **Plataforma:** Loja Magento 2.x com suporte a REST API.
- **Credenciais:** Integration Access Token (Bearer) com permissões de leitura em `Sales` e `Quotes`.

---

## 🌍 Configuração de Ambiente

Copie o `.env.example` para `.env` e preencha os valores:

```env
# Ambiente (development | production)
MODE=

# Magento 2 Integration
# Magento API credentials and configuration
MAGENTO_ACCESS_TOKEN=
MAGENTO_BASE_URL=

# Cart abandonment settings
CART_ABANDON_THRESHOLD_MINUTES=120
CHECK_INTERVAL_CRON="0 10-20 * * *"

# MySQL database credentials
MYSQL_HOST=
MYSQL_USER=
MYSQL_PASSWORD=
MYSQL_DATABASE=
MYSQL_PORT=

# Api local server configuration
API_HOST=
API_PORT=
API_TOKEN=

# Whatsapp API configuration
WHATSAPP_API_URL=
WHATSAPP_API_TOKEN=

# RD Station CRM
RD_CLIENT_ID=
RD_CLIENT_SECRET=
API_RDSTATION_HOST=
RD_OWNER_ID=
RD_DEAL_STAGE_ID=

# Painel de Logs de Automações (desligado por padrão)
LOGS_ENABLED=false
LOGS_API_URL=
LOGS_INGEST_KEY=
LOGS_ENVIRONMENT=production
LOGS_SERVICE_NAME=carrinho-abandonado
LOGS_TIMEOUT_MS=3000
```

Com `LOGS_ENABLED=true`, cada execução é registrada no Painel de Logs de Automações: `carrinho-abandonado-processar` (cada rodada do cron) e `carrinho-abandonado-limpar-base` (limpeza diária das 21:00).

## 🚀 Execução

O TypeScript é executado diretamente com `tsx` (não há etapa de build).

### Docker (produção)

```bash
docker compose up -d --build   # sobe/atualiza o container (restart: unless-stopped)
docker compose logs -f         # acompanha os logs (stdout/stderr)
docker compose down            # para o serviço
```

### Local

```bash
npm install
npm run dev        # modo watch
npm start          # execução simples
npm run typecheck  # checagem de tipos (tsc --noEmit)
```
