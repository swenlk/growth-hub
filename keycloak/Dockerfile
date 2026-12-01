FROM maven:3.9.9-eclipse-temurin-21 AS provider
WORKDIR /src
COPY providers/skip-update-password/pom.xml ./pom.xml
COPY providers/skip-update-password/src ./src
RUN mvn -q -DskipTests package

FROM quay.io/keycloak/keycloak:26.8.2
COPY --from=provider --chown=keycloak:keycloak /src/target/skip-update-password-1.0.0.jar /opt/keycloak/providers/skip-update-password.jar
COPY --chown=keycloak:keycloak themes/growth-hub /opt/keycloak/themes/growth-hub

ENV KC_DB=mysql
ENV KC_HEALTH_ENABLED=true
RUN /opt/keycloak/bin/kc.sh build

ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
