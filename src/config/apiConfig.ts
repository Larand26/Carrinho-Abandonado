import dotenv from "dotenv";
dotenv.config({ quiet: true });

export const apiConfig = {
  // URL base completa da API interna, já com a porta (ex.: http://192.168.9.160:3000)
  apiUrl: (process.env.API_HOST || "http://localhost:3000").replace(/\/+$/, ""),
  apiToken: process.env.API_TOKEN || "",
};
