.PHONY: build

build: node_modules/.bin/vsce
	mkdir -p ./builds
	npm run package -- --out ./builds/

node_modules/.bin/vsce:
	npm ci
