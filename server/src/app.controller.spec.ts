import { Test } from "@nestjs/testing";
import { AppController } from "./app.controller";
import { AppService } from "./app.service";
import { PrismaService } from "./prismaClient/prisma.service";
describe("AppController", () => {
  it("delegates the root response to the configured service", async () => {
    const prisma = { user: { findMany: jest.fn().mockResolvedValue([]) } };
    const module = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    expect(module.get(AppController).getHello()).toEqual({
      status: "ok",
      service: "MegaMart",
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
