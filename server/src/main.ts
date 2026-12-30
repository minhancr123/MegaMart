import { NestFactory } from "@nestjs/core";
import { join } from "node:path";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import { ValidationPipe } from "@nestjs/common";
import helmet from "helmet";
import { AppModule } from "./app.module";
import { GlobalExceptionFilter } from "./filters/global-exception.filter";
import type { NestExpressApplication } from "@nestjs/platform-express";

// Cho phép JSON.stringify tự động tuần tự hóa BigInt (Prisma price, v.v.)
(BigInt.prototype as any).toJSON = function () {
  const intVal = Number(this);
  return Number.isSafeInteger(intVal) ? intVal : this.toString();
};

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  app.enableShutdownHooks();
  // Behind nginx/reverse proxy, trust one hop so throttling sees real client IPs.
  app.set("trust proxy", 1);

  // Set global API prefix
  app.setGlobalPrefix("api");

  // Phục vụ ảnh upload cục bộ (fallback khi chưa cấu hình Cloudinary)
  app.useStaticAssets(
    process.env.LOCAL_UPLOAD_DIR || join(process.cwd(), "uploads"),
    { prefix: "/uploads/" },
  );

  // ============ SECURITY CONFIGURATIONS ============

  // 1. Helmet - HTTP Security Headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
      crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    }),
  );

  // 2. Global Validation Pipe - Sanitize all inputs
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // Strip non-whitelisted properties
      forbidNonWhitelisted: true, // Throw error if non-whitelisted properties
      transform: true, // Auto-transform payloads to DTO instances
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // 3. Global Exception Filter - Safe error handling
  app.useGlobalFilters(new GlobalExceptionFilter());

  // 4. Dynamic CORS - Read from environment
  const allowedOrigins = process.env.FRONTEND_URL
    ? process.env.FRONTEND_URL.split(",").map((url) => url.trim())
    : ["http://localhost:3000", "http://localhost:3001"];

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  });

  // Setup Swagger
  const config = new DocumentBuilder()
    .setTitle("MegaMart API")
    .setDescription("API documentation for MegaMart e-commerce platform")
    .setVersion("1.0")
    .addTag("auth", "Authentication endpoints")
    .addTag("users", "User management")
    .addTag("products", "Product management")
    .addTag("categories", "Category management")
    .addTag("orders", "Order management")
    .addTag("cart", "Shopping cart")
    .addTag("payments", "Payment processing")
    .addBearerAuth(
      {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        name: "JWT",
        description: "Enter JWT token",
        in: "header",
      },
      "JWT-auth",
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup("api", app, document, {
    swaggerOptions: {
      persistAuthorization: true,
    },
  });

  const port = process.env.PORT ?? 3001;
  await app.listen(port);

  console.log(`🚀 Server running on: http://localhost:${port}`);
  console.log(`📚 Swagger docs available at: http://localhost:${port}/api`);
}
bootstrap();
