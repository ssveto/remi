import * as Phaser from "phaser";

export function generateHumanAvatarTexture(scene: Phaser.Scene): void {
  const textureKey = "human_avatar";
  if (scene.textures.exists(textureKey)) return;

  // ─── copy the exact body from PlayerIconManager.ensureHumanTexture() ───
  const SIZE = 220;
  const CX = SIZE / 2;
  const CY = SIZE / 2 - 10;
  const WHITE = 0xffffff;
  const BLACK = WHITE;
  const OUTLINE = 2;
  const BACKGROUND = 0x444444;

  const g = scene.add.graphics();

  g.fillStyle(BACKGROUND);
  g.fillCircle(CX, CY + 10, CX - 2);

  // Face
  g.fillEllipse(CX, CY - 8, 86, 80);
  g.lineStyle(OUTLINE, BLACK);
  g.strokeEllipse(CX, CY - 8, 86, 80);

  // Hairline
  g.lineStyle(OUTLINE, BLACK);
  g.lineBetween(CX - 13, CY - 47, CX + 11, CY - 45);

  // Ears
  g.lineStyle(OUTLINE, BLACK);
  g.beginPath();
  g.arc(
    CX - 45,
    CY - 6,
    7,
    Phaser.Math.DegToRad(70),
    Phaser.Math.DegToRad(270),
    true,
  );
  g.strokePath();
  g.beginPath();
  g.arc(
    CX + 44,
    CY - 2,
    6,
    Phaser.Math.DegToRad(-110),
    Phaser.Math.DegToRad(80),
    true,
  );
  g.strokePath();

  // Hair tufts
  g.lineStyle(2, BLACK);
  g.lineBetween(CX - 32, CY - 44, CX - 39, CY - 42);
  g.lineBetween(CX - 39, CY - 42, CX - 34, CY - 36);
  g.lineBetween(CX - 34, CY - 36, CX - 41, CY - 33);
  g.lineBetween(CX - 41, CY - 33, CX - 29, CY - 31);
  g.lineBetween(CX + 30, CY - 46, CX + 38, CY - 41);
  g.lineBetween(CX + 38, CY - 41, CX + 32, CY - 37);
  g.lineBetween(CX + 32, CY - 37, CX + 40, CY - 34);
  g.lineBetween(CX + 40, CY - 34, CX + 28, CY - 30);

  // Glasses
  g.lineStyle(4, BLACK);
  g.strokeRoundedRect(CX - 34, CY - 26, 26, 22, 6);
  g.strokeRoundedRect(CX + 6, CY - 22, 22, 18, 4);
  g.lineBetween(CX - 8, CY - 13, CX + 8, CY - 16);
  g.lineBetween(CX - 34, CY - 15, CX - 44, CY - 10);
  g.lineBetween(CX + 28, CY - 13, CX + 42, CY - 14);

  // Eyes
  g.fillStyle(BLACK);
  g.fillEllipse(CX - 22, CY - 13, 6, 5);
  g.fillEllipse(CX + 15, CY - 15, 4, 4);

  // Nose
  g.fillStyle(BLACK);
  g.fillCircle(CX - 3, CY + 1, 2);
  g.fillCircle(CX + 3, CY + 1, 2);

  // Mustache
  const MX = CX - 2;
  const MY = CY + 16;
  g.fillStyle(BLACK);
  g.fillPoints(
    [
      new Phaser.Geom.Point(MX - 24, MY - 1),
      new Phaser.Geom.Point(MX - 17, MY - 6),
      new Phaser.Geom.Point(MX - 8, MY - 3),
      new Phaser.Geom.Point(MX - 2, MY - 8),
      new Phaser.Geom.Point(MX + 7, MY - 2),
      new Phaser.Geom.Point(MX + 19, MY - 5),
      new Phaser.Geom.Point(MX + 25, MY + 3),
      new Phaser.Geom.Point(MX + 21, MY + 8),
      new Phaser.Geom.Point(MX + 14, MY + 2),
      new Phaser.Geom.Point(MX + 9, MY + 7),
      new Phaser.Geom.Point(MX + 3, MY + 3),
      new Phaser.Geom.Point(MX - 3, MY + 6),
      new Phaser.Geom.Point(MX - 10, MY + 2),
      new Phaser.Geom.Point(MX - 18, MY + 7),
      new Phaser.Geom.Point(MX - 22, MY + 4),
      new Phaser.Geom.Point(MX - 26, MY + 2),
    ],
    true,
  );

  // Shoulders
  g.lineStyle(OUTLINE, BLACK);
  g.beginPath();
  g.arc(
    CX - 20,
    CY + 48,
    10,
    Phaser.Math.DegToRad(180),
    Phaser.Math.DegToRad(270),
    false,
  );
  g.strokePath();
  g.beginPath();
  g.arc(
    CX + 22,
    CY + 50,
    9,
    Phaser.Math.DegToRad(270),
    Phaser.Math.DegToRad(360),
    false,
  );
  g.strokePath();

  g.generateTexture(textureKey, SIZE, SIZE);
  g.destroy();
}
