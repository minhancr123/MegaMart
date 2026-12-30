import { Injectable, Logger } from "@nestjs/common";
import { v2 as cloudinary } from "cloudinary";
import { ConfigService } from "@nestjs/config";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);
  private readonly configured: boolean;

  constructor(private configService: ConfigService) {
    const cloudName = this.configService.get<string>("CLOUDINARY_CLOUD_NAME");
    const apiKey = this.configService.get<string>("CLOUDINARY_API_KEY");
    const apiSecret = this.configService.get<string>("CLOUDINARY_API_SECRET");
    const isPlaceholder = (v?: string) =>
      !v || /thay-bang|your[_-]|placeholder/i.test(v);
    this.configured = !(
      isPlaceholder(cloudName) ||
      isPlaceholder(apiKey) ||
      isPlaceholder(apiSecret)
    );
    if (this.configured) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
      });
      this.logger.log("✅ Cloudinary configured");
    } else {
      this.logger.warn(
        "Cloudinary chưa cấu hình — ảnh upload sẽ lưu cục bộ tại /uploads (chỉ dùng dev/demo).",
      );
    }
  }

  /** Thư mục lưu ảnh local khi chưa cấu hình Cloudinary. */
  getLocalRoot(): string {
    return (
      this.configService.get<string>("LOCAL_UPLOAD_DIR") ||
      path.join(process.cwd(), "uploads")
    );
  }

  private publicBaseUrl(): string {
    const base =
      this.configService.get<string>("API_PUBLIC_URL") ||
      `http://localhost:${this.configService.get<string>("PORT") || 3001}`;
    return base.replace(/\/+$/, "");
  }

  private async uploadLocal(
    file: Express.Multer.File,
    folder: string,
  ): Promise<{ url: string; publicId: string }> {
    const mime = String(file.mimetype || "").toLowerCase();
    const allowed: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/jpg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/avif": "avif",
    };
    const ext = allowed[mime];
    if (!ext) throw new Error("Chỉ chấp nhận tệp ảnh (jpg, png, webp, gif, avif)");
    if (file.size > 8 * 1024 * 1024)
      throw new Error("Ảnh quá lớn (tối đa 8MB)");
    const safeFolder = String(folder || "misc").replace(/[^a-zA-Z0-9_-]/g, "") || "misc";
    const dir = path.join(this.getLocalRoot(), safeFolder);
    await fs.mkdir(dir, { recursive: true });
    const filename = `${Date.now()}-${randomUUID()}.${ext}`;
    await fs.writeFile(path.join(dir, filename), file.buffer);
    const rel = `${safeFolder}/${filename}`;
    return {
      url: `${this.publicBaseUrl()}/uploads/${rel}`,
      publicId: `local:${rel}`,
    };
  }

  /**
   * Upload single image to Cloudinary (hoặc lưu local nếu chưa cấu hình).
   */
  async uploadImage(
    file: Express.Multer.File,
    folder: string = "products",
  ): Promise<{ url: string; publicId: string }> {
    if (!this.configured) return this.uploadLocal(file, folder);
    try {
      return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: `megamart/${folder}`,
            resource_type: "auto",
            transformation: [
              { width: 1000, height: 1000, crop: "limit" },
              { quality: "auto" },
              { fetch_format: "auto" },
            ],
          },
          (error, result) => {
            if (error) {
              this.logger.error("Upload failed:", error);
              return reject(error);
            }
            if (!result) {
              return reject(new Error("Upload failed: No result returned"));
            }
            resolve({
              url: result.secure_url,
              publicId: result.public_id,
            });
          },
        );

        uploadStream.end(file.buffer);
      });
    } catch (error) {
      this.logger.error("Error uploading to Cloudinary:", error);
      throw error;
    }
  }

  /**
   * Upload multiple images
   */
  async uploadMultipleImages(
    files: Array<Express.Multer.File>,
    folder: string = "products",
  ): Promise<Array<{ url: string; publicId: string; originalName: string }>> {
    const uploadPromises = files.map(async (file) => {
      const result = await this.uploadImage(file, folder);
      return {
        ...result,
        originalName: file.originalname,
      };
    });

    return Promise.all(uploadPromises);
  }

  /**
   * Delete image from Cloudinary
   */
  async deleteImage(publicId: string): Promise<void> {
    if (publicId?.startsWith("local:")) {
      const rel = publicId.slice("local:".length);
      const root = path.resolve(this.getLocalRoot());
      const target = path.resolve(root, rel);
      if (!target.startsWith(root + path.sep)) return;
      await fs.rm(target, { force: true });
      return;
    }
    try {
      await cloudinary.uploader.destroy(publicId);
      this.logger.log(`🗑️ Deleted image: ${publicId}`);
    } catch (error) {
      this.logger.error("Error deleting image:", error);
      throw error;
    }
  }

  /**
   * Delete multiple images
   */
  async deleteMultipleImages(publicIds: string[]): Promise<void> {
    const deletePromises = publicIds.map((id) => this.deleteImage(id));
    await Promise.all(deletePromises);
  }

  /**
   * Get all images from a folder
   */
  async getImagesFromFolder(folder: string = "products"): Promise<any[]> {
    try {
      const result = await cloudinary.api.resources({
        type: "upload",
        prefix: `megamart/${folder}`,
        max_results: 500,
      });

      return result.resources;
    } catch (error) {
      this.logger.error("Error fetching images:", error);
      throw error;
    }
  }

  /**
   * Search images by filename pattern
   */
  async searchImagesByPattern(pattern: string): Promise<any[]> {
    try {
      const result = await cloudinary.search
        .expression(`folder:megamart/products AND filename:${pattern}*`)
        .sort_by("created_at", "desc")
        .max_results(100)
        .execute();

      return result.resources;
    } catch (error) {
      this.logger.error("Error searching images:", error);
      throw error;
    }
  }

  /**
   * Get image info by public ID
   */
  async getImageInfo(publicId: string): Promise<any> {
    try {
      return await cloudinary.api.resource(publicId);
    } catch (error) {
      this.logger.error("Error getting image info:", error);
      throw error;
    }
  }

  /**
   * Generate optimized URL with transformations
   */
  getOptimizedUrl(
    publicId: string,
    options: {
      width?: number;
      height?: number;
      crop?: string;
      quality?: string;
      format?: string;
    } = {},
  ): string {
    return cloudinary.url(publicId, {
      transformation: [
        {
          width: options.width || 800,
          height: options.height || 800,
          crop: options.crop || "limit",
        },
        { quality: options.quality || "auto" },
        { fetch_format: options.format || "auto" },
      ],
    });
  }
}
