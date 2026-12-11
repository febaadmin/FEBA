from django.urls import path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register(r"", views.BulletinViewSet, basename="bulletin")

# Avant le routeur : « configuration » ne doit pas être lu comme un identifiant de bulletin.
urlpatterns = [
    path("configuration/", views.ConfigurationBulletinsView.as_view(), name="bulletins-configuration"),
] + router.urls
