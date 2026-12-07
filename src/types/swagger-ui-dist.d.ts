declare module 'swagger-ui-dist/swagger-ui-bundle' {
  interface SwaggerUiRequest {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    credentials?: RequestCredentials;
    [key: string]: unknown;
  }

  interface SwaggerUiOptions {
    domNode?: HTMLElement | null;
    dom_id?: string;
    url?: string;
    deepLinking?: boolean;
    docExpansion?: 'list' | 'full' | 'none';
    defaultModelsExpandDepth?: number;
    filter?: boolean | string;
    persistAuthorization?: boolean;
    tryItOutEnabled?: boolean;
    requestInterceptor?: (req: SwaggerUiRequest) => SwaggerUiRequest;
  }

  function SwaggerUIBundle(options: SwaggerUiOptions): unknown;
  export default SwaggerUIBundle;
}

declare module 'swagger-ui-dist/swagger-ui.css';
