declare module "*.css";

declare namespace NodeJS {
  interface ProcessEnv {
    NODE_ENV?: string;
  }
}

declare module "*.webp" {
  const url: string;
  export default url;
}

declare module "*.png" {
  const url: string;
  export default url;
}

declare module "*.mp4" {
  const url: string;
  export default url;
}

declare module "*.md" {
  const text: string;
  export default text;
}
