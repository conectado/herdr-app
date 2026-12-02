{
  description = "Herdr desktop app: terminals and coding agents that keep running";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    # vendor/ghostty is a submodule; ghostty-sys builds libghostty-vt from it.
    self.submodules = true;
  };

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      # gpui opens these at run time (dlopen), so the linker never sees them.
      runtimeLibs =
        pkgs: with pkgs; [
          vulkan-loader
          wayland
          libxkbcommon
          libx11
          libxcb
        ];

      herdr-app =
        pkgs:
        let
          inherit (pkgs) lib;
          cargoToml = lib.importTOML ./Cargo.toml;

          # Ghostty's Zig packages, fetched by Nix: the build sandbox has no network.
          zigDeps = pkgs.callPackage ./vendor/ghostty/build.zig.zon.nix { name = "ghostty-zig-packages"; };
          # crates/ghostty-sys/build.rs runs `$ZIG build ...` and `$ZIG env`.
          zig = pkgs.writeShellScript "zig" ''
            if [ "$1" = build ]; then
              shift
              exec ${pkgs.zig_0_16}/bin/zig build --system ${zigDeps} "$@"
            fi
            exec ${pkgs.zig_0_16}/bin/zig "$@"
          '';
        in
        pkgs.rustPlatform.buildRustPackage {
          pname = "herdr-app";
          inherit (cargoToml.package) version;

          src = lib.cleanSourceWith {
            src = ./.;
            filter =
              path: type:
              !(lib.elem (baseNameOf path) [
                "target"
                "dist"
                "node_modules"
                "flake.nix"
                "flake.lock"
              ]);
          };

          cargoLock = {
            lockFile = ./Cargo.lock;
            # llrt and quickjs-jit come from git; fetched at evaluation time
            # by their locked revisions, so no hashes to keep up to date here.
            allowBuiltinFetchGit = true;
          };

          nativeBuildInputs = with pkgs; [
            pkg-config
            rustPlatform.bindgenHook
            # ghostty-sys adds Zig's builtin headers when it finds no clang;
            # they clash with the ones bindgenHook already passes.
            clang
            copyDesktopItems
          ];

          buildInputs =
            with pkgs;
            [
              fontconfig
              freetype
              zstd
            ]
            ++ runtimeLibs pkgs;

          env.ZIG = zig;

          preBuild = ''
            export ZIG_GLOBAL_CACHE_DIR=$TMPDIR/zig-global-cache
          '';

          # The tests want a display and a core.
          doCheck = false;

          desktopItems = [
            (pkgs.makeDesktopItem {
              name = "herdr-app";
              desktopName = "Herdr";
              comment = "Terminals and coding agents that keep running";
              exec = "herdr-app";
              icon = "herdr-app";
              categories = [ "Development" ];
              startupWMClass = "herdr-app";
            })
          ];

          postInstall = ''
            install -Dm644 assets/icons/herdr-ui-icon-clean.svg \
              $out/share/icons/hicolor/scalable/apps/herdr-app.svg
          '';

          # After fixup's rpath shrinking, which would drop libraries nothing links.
          postFixup = ''
            patchelf --add-rpath ${lib.makeLibraryPath (runtimeLibs pkgs)} $out/bin/herdr-app
          '';

          meta = {
            description = "Herdr desktop app: terminals and coding agents that keep running";
            license = lib.licenses.asl20;
            mainProgram = "herdr-app";
            platforms = systems;
          };
        };
    in
    {
      packages = forAllSystems (pkgs: rec {
        herdr-app = self.lib.herdr-app pkgs;
        default = herdr-app;
      });

      lib.herdr-app = herdr-app;

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          inputsFrom = [ self.packages.${pkgs.stdenv.hostPlatform.system}.herdr-app ];
          packages = with pkgs; [
            zig_0_16
            just
            bun
            rust-analyzer
            clippy
            rustfmt
          ];
          LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath (runtimeLibs pkgs);
        };
      });
    };
}
