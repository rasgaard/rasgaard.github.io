.PHONY: help serve install build clean editor media icons

help:
	@echo "Available commands:"
	@echo "  make install  - Install dependencies (first time setup)"
	@echo "  make serve    - Start local development server"
	@echo "  make build    - Build the site"
	@echo "  make clean    - Clean build artifacts"
	@echo "  make editor   - Start local markdown editor (http://localhost:8001)"
	@echo "  make media    - Start the Shelf media tracker (http://localhost:8002)"
	@echo "  make icons    - Regenerate the Shelf app icons"

install:
	gem install bundler
	bundle install

serve: install
	bundle exec jekyll serve

build:
	bundle exec jekyll build

clean:
	bundle exec jekyll clean

editor:
	python3 tools/editor/server.py

media:
	python3 tools/media/server.py

icons:
	python3 tools/media/gen_icons.py
