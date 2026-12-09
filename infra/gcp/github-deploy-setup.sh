#!/usr/bin/env bash
# Prepara una sola vez el despliegue desde GitHub Actions (.github/workflows/deploy.yml), sin llaves JSON:
# Workload Identity Federation que solo acepta la rama main de wrhg1970/Cotizador-Xplore y una cuenta
# cotizador-deploy con lo mínimo que usa `APP_ONLY=1 infra/gcp/deploy.sh`. Se puede volver a correr.
# Uso (Cloud Shell, cuenta con rol Owner): bash infra/gcp/github-deploy-setup.sh
set -euo pipefail
PROJECT_ID=xploretogether-cotizador
REPO_ID=1430066528 # id numérico de wrhg1970/Cotizador-Xplore: sigue valiendo aunque el repo cambie de nombre
POOL=github
PROVIDER=github-oidc
SA_NAME=cotizador-deploy

exists() { "$@" >/dev/null 2>&1; }
gcloud config set project "$PROJECT_ID" >/dev/null
PN="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
SA="$SA_NAME@$PROJECT_ID.iam.gserviceaccount.com"

echo "== APIs"
gcloud services enable iamcredentials.googleapis.com sts.googleapis.com iam.googleapis.com \
  cloudresourcemanager.googleapis.com # deploy.sh usa `gcloud projects describe`

echo "== Cuenta de servicio $SA"
if ! exists gcloud iam service-accounts describe "$SA"; then
  gcloud iam service-accounts create "$SA_NAME" --display-name="Cotizador: despliegue desde GitHub Actions"
  sleep 15
fi
# viewer: describe de servicios/secretos/proyecto y leer los logs de Cloud Build.
for role in roles/run.admin roles/cloudbuild.builds.editor roles/cloudscheduler.admin \
  roles/serviceusage.serviceUsageConsumer roles/viewer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" \
    --role="$role" --condition=None >/dev/null
done
# Subir el código a Cloud Build.
gcloud storage buckets add-iam-policy-binding "gs://${PROJECT_ID}_cloudbuild" \
  --member="serviceAccount:$SA" --role=roles/storage.admin >/dev/null
# Desplegar con las cuentas de los servicios (y la de Compute, con la que corre Cloud Build).
for runtime in "cotizador-run-staging@$PROJECT_ID.iam.gserviceaccount.com" \
  "cotizador-run-prod@$PROJECT_ID.iam.gserviceaccount.com" \
  "cotizador-web@$PROJECT_ID.iam.gserviceaccount.com" "$PN-compute@developer.gserviceaccount.com"; do
  gcloud iam service-accounts add-iam-policy-binding "$runtime" --member="serviceAccount:$SA" \
    --role=roles/iam.serviceAccountUser >/dev/null
done
# La tarea diaria lleva el secreto del cron; solo esos dos secretos.
for s in cotizador-cron-secret cotizador-prod-cron-secret; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" \
    --role=roles/secretmanager.secretAccessor --condition=None >/dev/null
done

echo "== Workload Identity Federation"
exists gcloud iam workload-identity-pools describe "$POOL" --location=global ||
  gcloud iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub Actions"
CONDITION="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main'"
if exists gcloud iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool="$POOL"; then
  gcloud iam workload-identity-pools providers update-oidc "$PROVIDER" --location=global \
    --workload-identity-pool="$POOL" --attribute-condition="$CONDITION" >/dev/null
else
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --location=global \
    --workload-identity-pool="$POOL" --display-name="GitHub" \
    --issuer-uri=https://token.actions.githubusercontent.com \
    --attribute-mapping=google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref \
    --attribute-condition="$CONDITION"
fi
gcloud iam service-accounts add-iam-policy-binding "$SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PN/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/$REPO_ID" >/dev/null

echo
echo "Listo. Proveedor: projects/$PN/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER"
echo "Cuenta: $SA"
