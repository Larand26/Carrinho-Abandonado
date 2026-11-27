import type { ICarts } from "./interfaces/interfaces.js";
import { logger } from "./utils/logger.js";
import CartsController from "./controllers/CartsController.js";
import RdController from "./controllers/rdController.js";
import { appConfig } from "./config/appConfig.js";
import {
  currentLog,
  withLog,
  type LogExecution,
} from "./utils/logsPainel.js";

class App {
  async getCartsMagento(): Promise<ICarts[]> {
    const cartsResponse = await CartsController.getCartsMagento();

    if (!cartsResponse.success) {
      console.error(
        `[${appConfig.mode}] ${cartsResponse.message}`,
        cartsResponse.error,
      );
      // Sem os carrinhos do Magento a execução não cumpre o objetivo.
      await currentLog()?.finish({
        status: "error",
        message: `Falha ao buscar carrinhos no Magento (${cartsResponse.error}): execução interrompida`,
      });
      return [];
    }

    return cartsResponse.data as ICarts[];
  }

  async getCartsFromDatabase(carts: ICarts[]): Promise<ICarts[]> {
    const cartsResponse = await CartsController.getCartsFromDatabase(carts);
    if (!cartsResponse.success) {
      console.error(
        `[${appConfig.mode}] ${cartsResponse.message}`,
        cartsResponse.error,
      );
      return [];
    }

    return cartsResponse.data as ICarts[];
  }

  filterNewCarts(apiCarts: ICarts[], dbCarts: ICarts[]): ICarts[] {
    const dbCartIds = new Set(dbCarts.map((c) => c.cart_id));
    return apiCarts.filter((cart) => !dbCartIds.has(cart.cart_id));
  }

  filterCartsToProcess(carts: ICarts[]): ICarts[] {
    const now = new Date();
    return carts.filter((cart) => {
      const updatedAt = new Date(cart.updated_at);
      const minutesSinceUpdate =
        (now.getTime() - updatedAt.getTime()) / (1000 * 60);
      return minutesSinceUpdate >= appConfig.timeToProcessCart;
    });
  }

  async saveCartsToDatabase(carts: ICarts[]): Promise<ICarts[]> {
    const saveResponse = await CartsController.saveCartsToDatabase(carts);
    if (!saveResponse.success) {
      console.error(
        `[${appConfig.mode}] ${saveResponse.message}`,
        saveResponse.error,
      );
      return [];
    }
    return saveResponse.data as ICarts[];
  }

  async getSellerByCart(carts: ICarts[]): Promise<ICarts[]> {
    const sellerResponse = await CartsController.getSellerByCart(carts);
    if (!sellerResponse.success) {
      console.error(
        `[${appConfig.mode}] ${sellerResponse.message}`,
        sellerResponse.error,
      );
      return [];
    }

    const cartsWithSeller = sellerResponse.data as ICarts[];
    console.log(
      "Vendedores por carrinho:",
      JSON.stringify(
        cartsWithSeller.map((cart) => ({
          cart_id: cart.cart_id,
          seller_id: cart.seller_id,
        })),
      ),
    );

    return cartsWithSeller;
  }

  async notifySellers(carts: ICarts[]): Promise<void> {
    for (const cart of carts) {
      const response = await CartsController.notifySeller(cart);
      currentLog()?.increment(
        response.success ? "notificacoesEnviadas" : "notificacoesFalhas",
      );
      logger.info(
        `Notification for cart ${cart.cart_id}: ${response.message} para vendedor ${cart.seller_id}`,
      );
      if (!response.success) {
        logger.error(`Failed to notify seller for cart ${cart.cart_id}`);
      }
    }
  }

  // Salva / Atualiza carrinhos na RdStation
  async saveCartsToRdStation(carts: ICarts[]): Promise<void> {
    // Pega o token de acesso da RdStation
    const tokenResponse = await RdController.getRdAccessToken();
    if (!tokenResponse.success) {
      logger.error("Failed to get RD Access Token");
      return;
    }
    const token = tokenResponse.data.data;
    for (const cart of carts) {
      // Pega a organização pelo cnpj do cliente
      const organizationResponse = await RdController.getOrganizationByCnpj(
        cart.customer_cnpj,
        token,
      );

      // Se a organização não existir passa para a próxima
      if (!organizationResponse.success || !organizationResponse.data) {
        continue;
      }

      // Se a organização existir
      // Pega a negociação pelo id da organização
      const dealResponse = await RdController.getDealByOrganizationId(
        organizationResponse.data,
        token,
      );

      // Se a negociação não existir passa para a próxima
      if (!dealResponse.success || !dealResponse.data) {
        continue;
      }

      const [dealId, ownerId] = dealResponse.data.split("|");

      // Atualiza a negociação para carrinho abandonado
      const updateResponse = await RdController.updateDeal(dealId, token);

      if (!updateResponse.success) {
        continue;
      }
      currentLog()?.increment("rdNegociacoesAtualizadas");

      // Cria a tarefa para a negociação
      const taskResponse = await RdController.createTask(
        dealId,
        ownerId,
        token,
      );
      if (taskResponse.success) {
        currentLog()?.increment("rdTarefasCriadas");
      }
    }
  }

  async clearDatabase(): Promise<void> {
    return withLog(
      "carrinho-abandonado-limpar-base",
      async (log) => {
        const response = await CartsController.clearDatabase();
        if (!response.success) {
          console.error(
            `[${appConfig.mode}] Failed to clear database`,
            response.error,
          );
          await log.finish({
            status: "error",
            message: `Falha ao limpar a base diária: ${response.error}`,
          });
          return;
        }

        console.log(`[${appConfig.mode}] Banco de dados limpo com sucesso`);
        await log.finish({
          message: `Base diária limpa: ${log.counter("linhasRemovidas")} carrinhos removidos`,
        });
      },
      { twoPhase: false },
    );
  }

  async start() {
    return withLog("carrinho-abandonado-processar", (log) => this.run(log), {
      metadata: { limiteInatividadeMin: appConfig.timeToProcessCart },
    });
  }

  private async run(log: LogExecution) {
    const startedAt = new Date();
    console.log(
      `[${appConfig.mode}] Carrinho Abandonado: execução iniciada em ${startedAt.toISOString()}`,
    );
    // Pega os carrinhos da api
    const apiCarts = await this.getCartsMagento();
    logger.info(`Total de carrinhos encontrados na API: ${apiCarts.length}`);

    log.set({ carrinhosApi: apiCarts.length });

    if (apiCarts.length === 0) {
      logger.info("Nenhum carrinho encontrado na API. Encerrando processo.");
      // No-op se a busca no Magento falhou (a execução já foi finalizada como error).
      await log.finish({ message: "Nenhum carrinho ativo no Magento" });
      return;
    }

    // Pega os carrinhos do banco de dados
    const dbCarts = await this.getCartsFromDatabase(apiCarts);
    logger.info(
      `Total de carrinhos encontrados no banco de dados: ${dbCarts.length}`,
    );
    // Filtra apenas os carrinhos que não estão no banco de dados
    const newCarts = this.filterNewCarts(apiCarts, dbCarts);
    logger.info(`Total de carrinhos novos para processar: ${newCarts.length}`);
    // filtra carrinhos que tem o tempo X para serem processados
    const cartsToProcess = this.filterCartsToProcess(newCarts);
    logger.info(`Total de carrinhos para processar: ${cartsToProcess.length}`);

    log.set({
      carrinhosJaProcessados: dbCarts.length,
      carrinhosNovos: newCarts.length,
      carrinhosParaProcessar: cartsToProcess.length,
    });

    if (cartsToProcess.length === 0) {
      logger.info("Nenhum carrinho para processar. Encerrando processo.");
      await log.finish({
        message: `Nenhum carrinho abandonado: ${apiCarts.length} ativos, ${newCarts.length} novos, nenhum inativo há ${appConfig.timeToProcessCart} min`,
      });
      return;
    }

    // Contadores zerados para aparecerem no painel mesmo sem ocorrências.
    log.set({
      rdOrganizacaoNaoEncontrada: 0,
      rdNegociacaoNaoEncontrada: 0,
      rdNegociacoesAtualizadas: 0,
      rdTarefasCriadas: 0,
      rdFalhas: 0,
      vendedorFallback: 0,
      notificacoesEnviadas: 0,
      notificacoesFalhas: 0,
    });

    // Salva os carrinhos na RdStation
    await this.saveCartsToRdStation(cartsToProcess);
    logger.info(
      `Total de carrinhos salvos na RdStation: ${cartsToProcess.length}`,
    );

    // Salva os carrinhos no banco de dados
    const saveResponse = await this.saveCartsToDatabase(cartsToProcess);
    logger.info(
      `Total de carrinhos salvos no banco de dados: ${saveResponse.length}`,
    );
    // Pega o vendedor responsável por cada carrinho
    const cartsWithSeller = await this.getSellerByCart(cartsToProcess);
    logger.info(
      `Total de carrinhos com vendedor atribuído: ${cartsWithSeller.length}`,
    );

    // Avisa os vendedores que tem um carrinho novo para ser processado
    await this.notifySellers(cartsWithSeller);

    console.log(
      `[${appConfig.mode}] Processamento concluído com sucesso em ${Date.now() - startedAt.getTime()}ms`,
      JSON.stringify({
        apiCarts: apiCarts.length,
        dbCarts: dbCarts.length,
        newCarts: newCarts.length,
        cartsToProcess: cartsToProcess.length,
        cartsSaved: saveResponse.length,
        cartsWithSeller: cartsWithSeller.length,
      }),
    );

    log.set({
      carrinhosGravados: saveResponse.length,
      carrinhosComVendedor: cartsWithSeller.length,
    });
    const enviadas = log.counter("notificacoesEnviadas");
    const falhas = log.counter("notificacoesFalhas");
    const resumo =
      `${cartsToProcess.length} carrinhos abandonados: ` +
      `${enviadas} de ${cartsWithSeller.length} vendedores notificados` +
      (falhas ? `, ${falhas} falha(s) no WhatsApp` : "") +
      `, ${log.counter("rdNegociacoesAtualizadas")} negociações atualizadas no RD`;
    // Havia carrinhos e nenhum vendedor foi avisado: objetivo não cumprido.
    await log.finish(
      enviadas === 0 ? { status: "error", message: resumo } : { message: resumo },
    );
  }
}

export default App;
