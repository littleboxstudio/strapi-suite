// The tests program extends the server tsconfig (node module resolution), which cannot resolve the
// `@strapi/strapi/admin` export map. Admin gateways import only `getFetchClient` from it; tests that
// load a gateway mock that module and inject their own HTTP client.
declare module '@strapi/strapi/admin' {
  type FetchResponse = { data: any; status?: number };
  export const getFetchClient: () => {
    get(url: string, config?: any): Promise<FetchResponse>;
    post(url: string, body?: any, config?: any): Promise<FetchResponse>;
    put(url: string, body?: any, config?: any): Promise<FetchResponse>;
    del(url: string, config?: any): Promise<FetchResponse>;
  };
}
