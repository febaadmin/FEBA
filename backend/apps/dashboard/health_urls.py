from django.urls import path
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import AllowAny

import os
import re


def version_deployee():
    """Commit déployé (variable FEBA_VERSION fixée à la construction de l'image) ;
    seule une empreinte hexadécimale est exposée, jamais une autre valeur."""
    v = os.environ.get("FEBA_VERSION", "")
    return v if re.fullmatch(r"[0-9a-f]{7,40}", v) else "inconnue"


class HealthView(APIView):
    permission_classes = [AllowAny]
    def get(self, request):
        return Response({"status": "ok", "service": "FEBA School Management", "version": version_deployee()})

urlpatterns = [path("", HealthView.as_view(), name="health")]