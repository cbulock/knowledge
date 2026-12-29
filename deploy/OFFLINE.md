# Install Offline Knowledge without internet

Start with Docker installed and running. Transfer a matching image archive and the data you want to install. A [signed collection transfer](COLLECTIONS.md) and Wikipedia text and media packages can be installed independently. Keep the packages on disk or USB for reinstalling. The application and all interface assets are included in the image.

## Raspberry Pi 4 with 64-bit Linux

From the folder containing the exported files, run these commands.

```sh
docker load -i reader-arm64.tar
docker run -d --name offline-knowledge --restart unless-stopped -e SHELF_AUTO=0 -p 127.0.0.1:8080:8080 -p 127.0.0.1:8081:8081 -v offline-knowledge-data:/library offline-knowledge:collections-arm64
```

For an x86-64 computer use `reader-amd64.tar` and `offline-knowledge:collections-amd64` instead. If you are operating a headless Pi from another computer, keep the loopback binding and run `ssh -L 8080:127.0.0.1:8080 -L 8081:127.0.0.1:8081 user@pi-host` on that computer with the appropriate login.

Use the tag printed by `docker load` if your archive uses another name. Earlier reader images only support `.okp` files. The steps below test the optional Wikipedia packages.

1. Open [Manage library](http://127.0.0.1:8080/?library=1) and select **Import package**.
2. Choose the file containing `.text.` in its name. Wait for confirmation, then import the matching `.media.` file if wanted. The included local demonstration media package covers Earth and Stellar birthline only.
3. Return home and search for **Stellar birthline**. Follow the Hertzsprung–Russell diagram link.
4. Run `docker restart offline-knowledge` and reopen the article. The named volume holds the installed library.

The Simple English text edition needs approximately 1.58 GB of available library storage. Allow room for a second complete edition during updates, plus any optional media. Do not share a writable library directory between running readers. Only import files from trusted builders. The reader is designed for a private local machine.

## Create transfer images on a build machine

Run from the source checkout with Docker Buildx and the required build images available. Create the output folder first.

```sh
docker buildx build --platform linux/arm64 --load -t offline-knowledge:collections-arm64 .
docker save -o reader-arm64.tar offline-knowledge:collections-arm64
docker buildx build --platform linux/amd64 --load -t offline-knowledge:collections-amd64 .
docker save -o reader-amd64.tar offline-knowledge:collections-amd64
```
