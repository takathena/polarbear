// Error API seragam → respons JSON {error: "..."} dengan status HTTP.
package main

import (
	"log"
	"net/http"
)

type ApiError struct {
	Status int
	Body   map[string]any
}

func (e *ApiError) Error() string { return e.Body["error"].(string) }

func newApiError(status int, code string) *ApiError {
	return &ApiError{Status: status, Body: map[string]any{"error": code}}
}

func (e *ApiError) with(key string, value any) *ApiError {
	e.Body[key] = value
	return e
}

func errBad(code string) *ApiError { return newApiError(http.StatusBadRequest, code) }
func errUnauthorized() *ApiError   { return newApiError(http.StatusUnauthorized, "unauthorized") }
func errForbidden() *ApiError      { return newApiError(http.StatusForbidden, "forbidden") }
func errNotFound() *ApiError       { return newApiError(http.StatusNotFound, "not_found") }
func errInternal(msg string) *ApiError {
	log.Printf("internal error: %s", msg)
	return newApiError(http.StatusInternalServerError, "internal")
}
func errDB(err error) *ApiError { return errInternal("db: " + err.Error()) }
