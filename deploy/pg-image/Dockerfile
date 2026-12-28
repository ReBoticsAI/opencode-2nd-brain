# syntax=docker/dockerfile:1
# Second Brain PostgreSQL image: pgvector/pgvector:pg18 base (Debian trixie, PG 18.7)
# plus the pgGraph 1.2.1 extension files from Evokoa's official pg18 image.
# pgGraph's published pg18 artifact is built on Debian bookworm/PG 18.4; the shared
# library has only libc/libgcc dependencies and is loaded here in PG 18.7. Verified
# with CREATE EXTENSION graph, graph.build(), graph.traverse(), graph.shortest_path()
# and graph.gql() before rollout. Keep the base image and pgGraph tag pinned together.
FROM pgvector/pgvector:pg18

COPY --from=ghcr.io/evokoa/pggraph:pg18-1.2.1 /usr/share/postgresql/18/extension/graph.control /usr/share/postgresql/18/extension/
COPY --from=ghcr.io/evokoa/pggraph:pg18-1.2.1 /usr/share/postgresql/18/extension/graph--1.0.0--1.1.0.sql /usr/share/postgresql/18/extension/
COPY --from=ghcr.io/evokoa/pggraph:pg18-1.2.1 /usr/share/postgresql/18/extension/graph--1.1.0--1.2.0.sql /usr/share/postgresql/18/extension/
COPY --from=ghcr.io/evokoa/pggraph:pg18-1.2.1 /usr/share/postgresql/18/extension/graph--1.2.0--1.2.1.sql /usr/share/postgresql/18/extension/
COPY --from=ghcr.io/evokoa/pggraph:pg18-1.2.1 /usr/share/postgresql/18/extension/graph--1.2.1.sql /usr/share/postgresql/18/extension/
COPY --from=ghcr.io/evokoa/pggraph:pg18-1.2.1 /usr/lib/postgresql/18/lib/graph.so /usr/lib/postgresql/18/lib/graph.so

LABEL org.opencontainers.image.description="Second Brain PostgreSQL 18 with pgvector and pgGraph 1.2.1"
